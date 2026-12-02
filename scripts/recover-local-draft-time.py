#!/usr/bin/env python3
"""Build a repaired SQLite copy of a local Blotter practice after manually entered draft time is deleted."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import os
from pathlib import Path
import sqlite3
import tempfile
import uuid


def require(condition, message):
    if not condition:
        raise ValueError(message)


def open_existing(path):
    connection = sqlite3.connect(path.resolve(strict=True).as_uri() + "?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def portability_state(database):
    state = database.execute(
        "SELECT source_identity, epoch, import_job, applying FROM rer_portability_state WHERE id=1"
    ).fetchone()
    require(state and state["import_job"] is None and state["applying"] == 0,
            "Both databases need settled portability state")
    journal = database.execute(
        "SELECT tombstone FROM rer_portability_journal WHERE source=? ORDER BY tombstone",
        (state["source_identity"],),
    ).fetchall()
    return state["source_identity"], state["epoch"], journal


def recover(source, target, entries, owner, reason):
    target.execute("PRAGMA foreign_keys=ON")
    with target:
        require(portability_state(source) == portability_state(target),
                "The restored source and damaged database differ in practice identity or erasure history")
        require(source.execute(
            "SELECT 1 FROM rer_portability_jobs WHERE kind='import' AND phase='complete'"
        ).fetchone(),
                "Use a database restored through Blotter's native archive import")
        migrations = "SELECT name FROM d1_migrations ORDER BY id"
        require(source.execute(migrations).fetchall() == target.execute(migrations).fetchall(),
                "Both databases must have the same applied migrations")
        columns = target.execute("PRAGMA table_info(b_time)").fetchall()
        require(columns and columns == source.execute("PRAGMA table_info(b_time)").fetchall(),
                "Restore the archive and prepare the damaged copy at the same Blotter version")
        require(target.execute(
            "SELECT 1 FROM oa_operators WHERE email=? AND role='owner' AND status='active'", (owner,)
        ).fetchone(), "Name an active principal in the damaged installation")

        column_names = ", ".join('"' + column["name"].replace('"', '""') + '"' for column in columns)
        placeholders = ", ".join("?" for _ in columns)
        at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        for entry_id in entries:
            row = source.execute(f"SELECT {column_names} FROM b_time WHERE id=?", (entry_id,)).fetchone()
            require(row and row["created_channel"] == "person",
                    f"{entry_id}: no matching person-recorded time in the archive")
            # Timers and suggestions also emit time.added. Only the native API has a replay receipt.
            require(source.execute(
                """SELECT 1 FROM b_audit WHERE action='time.added' AND object_id=? AND actor=?
                   AND detail NOT GLOB '* from a timer started *'
                   AND detail NOT GLOB '* from a suggestion for *'
                   AND NOT EXISTS (SELECT 1 FROM b_api_time_writes WHERE entry_id=?)""",
                (entry_id, row["person_email"], entry_id),
            ).fetchone(), f"{entry_id}: only manually entered time can be recovered")
            require(not source.execute("SELECT 1 FROM b_time_status WHERE entry_id=?", (entry_id,)).fetchone(),
                    f"{entry_id}: only unsubmitted drafts can be recovered")
            require(not target.execute("SELECT 1 FROM b_time WHERE id=?", (entry_id,)).fetchone(),
                    f"{entry_id}: the later copy already has this entry")
            require(not target.execute(
                "SELECT 1 FROM b_audit WHERE object_id=? AND action IN ('time.returned','time.approved')",
                (entry_id,),
            ).fetchone(), f"{entry_id}: the entry was reviewed before deletion")
            deletion_query = "SELECT id,at FROM b_audit WHERE action='time.deleted' AND object_id=?"
            earlier_deletions = set(source.execute(deletion_query, (entry_id,)).fetchall())
            later_deletions = set(target.execute(deletion_query, (entry_id,)).fetchall()) - earlier_deletions
            require(later_deletions,
                    f"{entry_id}: the later copy has no matching post-backup deletion")
            last_deletion = max(event["at"] for event in later_deletions)
            replacement = target.execute(
                """SELECT id FROM b_time WHERE job_id=? AND person_email=? AND date=?
                   AND minutes=? AND description=? AND step_ordinal IS ? AND created_at>=?
                   ORDER BY created_at,id LIMIT 1""",
                (row["job_id"], row["person_email"], row["date"], row["minutes"],
                 row["description"], row["step_ordinal"], last_deletion),
            ).fetchone()
            if replacement:
                raise ValueError(f"{entry_id}: later time entry {replacement['id']} may already record this work")
            old_job = source.execute("SELECT client_id FROM b_jobs WHERE id=?", (row["job_id"],)).fetchone()
            require(old_job, f"{entry_id}: the archive is missing the related job")
            job = target.execute(
                """SELECT 1 FROM b_jobs j JOIN b_clients c ON c.id=j.client_id
                   WHERE j.id=? AND j.client_id=? AND j.status='open' AND j.currency=?
                     AND c.lifecycle='active' AND c.erased_at IS NULL
                     AND (? IS NULL OR EXISTS (
                       SELECT 1 FROM b_job_steps s WHERE s.job_id=j.id AND s.ordinal=?
                     ))""",
                (row["job_id"], old_job["client_id"], row["currency"], row["step_ordinal"], row["step_ordinal"]),
            ).fetchone()
            require(job, f"{entry_id}: the current job, client, currency or task cannot accept this draft")
            require(not target.execute(
                "SELECT 1 FROM b_periods WHERE ? BETWEEN start_date AND end_date", (row["date"],)
            ).fetchone(), f"{entry_id}: the billing period is closed")
            target.execute(f"INSERT INTO b_time({column_names}) VALUES({placeholders})", tuple(row))
            target.execute(
                """INSERT INTO b_audit(id,actor,action,object_id,detail,at)
                   VALUES(?,?,'time.recovered',?,?,?)""",
                (str(uuid.uuid4()), owner, entry_id, reason, at),
            )

        require(target.execute("PRAGMA quick_check").fetchone()[0] == "ok"
                and not target.execute("PRAGMA foreign_key_check").fetchone(),
                "The candidate database failed its integrity checks")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--restored", required=True, type=Path, help="Database from the isolated native restore")
    parser.add_argument("--damaged", required=True, type=Path, help="Database from the stopped installation")
    parser.add_argument("--output", required=True, type=Path, help="New private candidate file")
    parser.add_argument("--principal", required=True, help="Active principal's sign-in email")
    parser.add_argument("--reason", required=True, help="Short incident reference for the audit log")
    parser.add_argument("entries", nargs="+", help="Exact accidentally deleted time entry IDs")
    args = parser.parse_args()

    try:
        require(len(args.entries) == len(set(args.entries)), "Supply each entry ID once")
        require(0 < len(args.reason.strip()) <= 500, "Supply a reason of at most 500 characters")
        with closing(open_existing(args.restored)) as source, closing(open_existing(args.damaged)) as damaged:
            require(not args.restored.samefile(args.damaged), "Use two different input databases")
            with tempfile.TemporaryDirectory(prefix=".blotter-recovery-", dir=args.output.parent) as directory:
                candidate = Path(directory) / "candidate.sqlite"
                with closing(sqlite3.connect(candidate)) as target:
                    candidate.chmod(0o600)
                    target.row_factory = sqlite3.Row
                    damaged.backup(target)
                    target.execute("PRAGMA journal_mode=DELETE")
                    recover(source, target, args.entries, args.principal, args.reason.strip())
                # Publish the checked, closed database atomically and refuse to replace an existing file.
                os.link(candidate, args.output)
    except (ValueError, sqlite3.Error, OSError) as error:
        parser.exit(1, f"Recovery refused: {error}\n")

    print(f"Recovered {len(args.entries)} draft time entries into the candidate database")


if __name__ == "__main__":
    main()
