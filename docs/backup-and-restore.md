# Backup and restore

Download a whole-practice archive, and restore it into an empty installation when you need to move or recover the practice.

## Download an archive

As the principal, open **Team & safety → Backup and restore → Download practice archive**. Keep the `.rer` archive in a private backup location: it contains practice data and client documents.

The archive includes clients, templates, jobs, document requests and files, time, exports, imports and the audit log. Sign-in accounts, sessions, agent keys and client upload links are excluded. After a move, create fresh agent keys and send fresh client reminders.

You can also export from the checkout:

```sh
rer export --output exports/practice.rer
```

## Restore in the app

Prepare an empty installation. As its principal, open **Team & safety → Backup and restore → Restore into this empty installation**. Choose the archive, type `RESTORE` and press **Restore**.

Restore requires an empty destination. It is not a merge into an existing practice. The practice data, approved exports and history return; the destination retains its new sign-in identity.

## Restore from the command line

In a new, empty checkout, copy the archive into its `exports` folder. The input path must be inside that checkout.

```sh
rer import --input exports/practice.rer --yes
rer dev
```

The checkout gets a new local owner. Open the new sign-in link `rer dev` prints and finish setup to use the restored practice.

## Recover selected draft time after a staff mistake

Use this procedure for a local installation when manually entered, unsubmitted
time was deleted and the practice has since recorded more work. The usual
archive restore prepares an isolated source for the missing entries. The
repair starts from the current database so later entries, sign-ins, client
links and intentional deletions stay in place.

1. Hold practice writes. As the principal, take a fresh archive of the
   damaged practice after **Confirm sensitive access**. Keep it and the
   last good archive private. In the audit log, identify each accidental
   `time.deleted` event and take its time entry ID from the event's object ID.
2. At the same Blotter commit, set up an empty local checkout on a separate
   port with external delivery disabled. Restore the good archive there and
   supply the damaged archive as its later erasure journal. Confirm that the
   original job and draft entries open in the restored practice.
3. Stop both installations and confirm their listeners and database writers
   have exited. Identify the D1 database file in each checkout under
   `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/`. In a standard Blotter
   install there is one practice `.sqlite` file alongside `metadata.sqlite`.
   Use the practice files. Keep a stopped backup of the damaged database and
   any SQLite sidecars for undo, and create the candidate in private storage.

   ```sh
   python3 scripts/recover-local-draft-time.py \
     --restored "$RESTORED_DB" --damaged "$DAMAGED_DB" \
     --output "$PRIVATE_DIR/repaired.sqlite" \
     --principal "$OWNER_EMAIL" --reason "$INCIDENT_REFERENCE" \
     "$FIRST_DELETED_ENTRY_ID" "$SECOND_DELETED_ENTRY_ID"
   ```

   Pass only IDs the principal confirmed were deleted by mistake. Check
   whether anyone re-entered the work, including entries with changed
   descriptions or minutes. The command rejects an entry if the current
   history shows it was reviewed or suggests the same work was re-entered.
   Reconcile those cases with the principal using the current time records.
   The command writes each accepted entry with its original ID, job, author,
   date, rate and cents and a `time.recovered` audit event. It requires a
   matching practice, migration history and erasure journal, and an open job
   and billing period. It publishes the candidate only after all requested
   entries and integrity checks pass.
4. Rehearse the candidate on a stopped copy of the damaged installation with
   external delivery disabled. Compare the historical and current counts.
   Check that the candidate adds the requested drafts and audit events, and
   keeps the later work, intentional absences and approved billing CSV.
5. With the original installation still stopped, move its database and any
   sidecars together to the private undo location and put the candidate at
   the original database path. Restart on the original port. Repeat the
   recovery checks and verify principal sign-in and customer access before
   releasing the write hold. If a check fails, stop, remove the candidate
   and its sidecars from the running path and move the original database and
   sidecars back together.

For other records or hosted installations, rehearse the recovery on an
isolated restore and reconcile later work with the principal before any switch.

Run the local recovery regression tests with `python3 tests/recover-local-draft-time.py`.

## After erasing a file

**Team & safety → Erase a client file** permanently removes the selected file's bytes. You must type its filename and give a reason. Its name, hash and history remain.

Make a new archive after an erasure and retire older archives. An older archive cannot be restored without a newer archive carrying the erasure journal. In the app, supply that newer archive in the second Restore file field. From the command line:

```sh
rer import --input exports/older.rer --journal exports/newer.rer --yes
```

The journal keeps erased file bytes from coming back during restore. `rer reset --yes` deletes local data and settings; export the practice first if you need to keep it.
