-- A human enables reminders per signing attempt. Previous requests have no schedule.
ALTER TABLE b_signatures ADD COLUMN reminder_hours INTEGER CHECK(reminder_hours BETWEEN 1 AND 168);
ALTER TABLE b_signatures ADD COLUMN reminder_set_at TEXT;
ALTER TABLE b_signatures ADD COLUMN reminder_set_by TEXT;
CREATE INDEX b_signatures_reminders ON b_signatures(reminder_set_by) WHERE status='pending' AND reminder_hours IS NOT NULL;
