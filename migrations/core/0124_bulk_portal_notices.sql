-- The original channel column is constrained to email in existing installations.
-- Destination extends it without rebuilding tables used by bulk history and events.
ALTER TABLE b_bulk_batches ADD COLUMN destination TEXT NOT NULL DEFAULT 'email'
 CHECK(destination='email' OR (destination='portal' AND class='engagement'));
CREATE TRIGGER b_bulk_batches_destination_fixed BEFORE UPDATE OF destination ON b_bulk_batches
 WHEN NEW.destination IS NOT OLD.destination
 BEGIN SELECT RAISE(ABORT,'immutable batch: destination is fixed at preview'); END;

-- An inbox notice belongs to the exact accepted grant selected at preview.
-- The grant coordinates are historical references, never authentication secrets.
ALTER TABLE b_bulk_recipients ADD COLUMN portal_account_id TEXT;
ALTER TABLE b_bulk_recipients ADD COLUMN portal_accepted_at TEXT;
CREATE INDEX b_bulk_recipients_portal_inbox ON b_bulk_recipients(client_id,contact_id,portal_account_id,attempted_at)
 WHERE status='delivered' AND portal_account_id IS NOT NULL;
