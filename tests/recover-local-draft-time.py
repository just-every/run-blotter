"""Exercise local recovery against the seed's actual D1 schema."""

from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts/recover-local-draft-time.py"
OWNER = "principal@example.test"
DAY = "2026-01-05"
BEFORE = DAY + "T09:00:00.000Z"
AFTER = DAY + "T10:00:00.000Z"
REENTRY = DAY + "T11:00:00.000Z"


class RecoveryTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="blotter-recovery-", dir=Path.home())
        self.addCleanup(directory.cleanup)
        self.restored = Path(directory.name) / "restored.sqlite"
        self.damaged = Path(directory.name) / "damaged.sqlite"
        self.output = Path(directory.name) / "candidate.sqlite"
        with closing(sqlite3.connect(self.restored)) as db, db:
            db.execute("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY, name TEXT)")
            for migration in sorted((ROOT / "migrations/core").glob("*.sql")):
                db.executescript(migration.read_text())
                db.execute("INSERT INTO d1_migrations(name) VALUES(?)", (migration.name,))
            db.execute("INSERT INTO rer_portability_state(id,source_identity) VALUES(1,'practice')")
            db.execute("INSERT INTO rer_portability_jobs(id,kind,actor,phase,metadata) VALUES('restore','import',?,'complete','{}')", (OWNER,))
            db.execute("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES('principal',?,'Principal','owner','active',0)", (OWNER,))
            db.execute("INSERT INTO b_clients(id,name,revision,created_at) VALUES('client','Harbour Ledger','r',?)", (BEFORE,))
            db.execute("""INSERT INTO b_templates(id,name,recurrence,steps,requests,created_by,created_at)
                          VALUES('template','Close','monthly','[]','[]',?,?)""", (OWNER, BEFORE))
            db.execute("""INSERT INTO b_jobs(id,client_id,template_id,title,period_start,period_label,due_date,due_note,
                                            preparer_email,reviewer_email,status,fee_cents,revision,created_by,created_channel,created_at,currency)
                          VALUES('job','client','template','Close',?,'January',?,'',?,?,'open',0,'r',?,'person',?,'AUD')""",
                       (DAY, DAY, OWNER, OWNER, OWNER, BEFORE))
            self.insert_time(db, "lost")
        with closing(sqlite3.connect(self.restored)) as db, closing(sqlite3.connect(self.damaged)) as damaged:
            db.backup(damaged)
        with closing(sqlite3.connect(self.damaged)) as db, db:
            db.execute("DELETE FROM rer_portability_jobs")
            db.execute("DELETE FROM b_time WHERE id='lost'")
            self.audit(db, "deletion", "time.deleted", "lost", "13 min", AFTER)

    def insert_time(self, db, entry, at=BEFORE, description="Reconcile cash", rate=10001, amount=2167):
        db.execute("""INSERT INTO b_time(id,job_id,person_email,date,minutes,rate_cents,amount_cents,description,
                                         created_by,created_channel,created_at,rate_source,currency)
                      VALUES(?,'job',?,?,13,?,?,?,?, 'person',?,'staff','AUD')""",
                   (entry, OWNER, DAY, rate, amount, description, OWNER, at))
        self.audit(db, "added-" + entry, "time.added", entry, f"13 min at {rate} (staff)", at)

    def audit(self, db, event, action, entry, detail, at):
        db.execute("INSERT INTO b_audit VALUES(?,?,?,?,?,?)", (event, OWNER, action, entry, detail, at))

    def recover(self, *entries, launcher=None):
        return subprocess.run(
            [sys.executable, *(launcher or []), str(SCRIPT),
             "--restored", str(self.restored), "--damaged", str(self.damaged),
             "--output", str(self.output), "--principal", OWNER, "--reason", "INC-1", *entries],
            check=False, capture_output=True, text=True,
        )

    def assert_refused(self):
        inputs = [path.read_bytes() for path in (self.restored, self.damaged)]
        result = self.recover("lost")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertFalse(self.output.exists())
        self.assertEqual(inputs, [path.read_bytes() for path in (self.restored, self.damaged)])

    def test_refuses_duplicate_reentered_after_deletion_at_a_new_rate(self):
        with closing(sqlite3.connect(self.damaged)) as db, db:
            self.insert_time(db, "replacement", REENTRY, rate=12001, amount=2600)
            db.execute("""INSERT INTO b_time_status(entry_id,person_email,week_start,status,submitted_at,decided_by,decided_at)
                          VALUES('replacement',?,?,'approved',?,?,?)""", (OWNER, DAY, REENTRY, OWNER, REENTRY))
        self.assert_refused()

    def test_refuses_a_draft_that_was_returned_between_backup_and_deletion(self):
        with closing(sqlite3.connect(self.damaged)) as db, db:
            self.audit(db, "return", "time.returned", "lost", "Wrong billable work", DAY + "T09:30:00.000Z")
        self.assert_refused()

    def test_refuses_a_timer_stopped_by_the_person(self):
        with closing(sqlite3.connect(self.restored)) as db, db:
            db.execute("UPDATE b_audit SET detail=detail || ' from a timer started ' || ? WHERE id='added-lost'", (BEFORE,))
        self.assert_refused()

    def test_refuses_native_api_time_with_a_replay_receipt(self):
        for path in (self.restored, self.damaged):
            with closing(sqlite3.connect(path)) as db, db:
                db.execute("INSERT INTO b_api_time_writes VALUES(?,?,?,'lost','client',?)",
                           (OWNER, "a" * 64, "b" * 64, BEFORE))
        self.assert_refused()

    def test_interruption_cannot_publish_an_incomplete_candidate(self):
        launcher = ["-c", """
import runpy
import sys

def interrupt(event, args):
    if event == 'sqlite3.connect' and not str(args[0]).startswith('file:'):
        raise KeyboardInterrupt

sys.addaudithook(interrupt)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name='__main__')
"""]
        result = self.recover("lost", launcher=launcher)
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(self.output.exists(), "An interrupted copy appeared at the final path")

    def test_recovers_only_selected_rows_with_original_aud_cents_and_audit(self):
        with closing(sqlite3.connect(self.restored)) as db, db:
            self.insert_time(db, "intentionally-removed")
        with closing(sqlite3.connect(self.damaged)) as db, db:
            self.audit(db, "intentional", "time.deleted", "intentionally-removed", "13 min", AFTER)
            self.insert_time(db, "later", REENTRY, description="Review the closing balance")
        result = self.recover("lost")
        self.assertEqual(result.returncode, 0, result.stderr)
        with closing(sqlite3.connect(self.output)) as db:
            self.assertEqual(db.execute("SELECT id,minutes,rate_cents,amount_cents,currency FROM b_time ORDER BY id").fetchall(),
                             [("later", 13, 10001, 2167, "AUD"), ("lost", 13, 10001, 2167, "AUD")])
            self.assertEqual(db.execute("SELECT actor,object_id,detail FROM b_audit WHERE action='time.recovered'").fetchall(),
                             [(OWNER, "lost", "INC-1")])
            self.assertEqual(db.execute("SELECT count(*) FROM b_time_status").fetchone()[0], 0)
        before = self.output.read_bytes()
        self.assertNotEqual(self.recover("lost").returncode, 0)
        self.assertEqual(self.output.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
