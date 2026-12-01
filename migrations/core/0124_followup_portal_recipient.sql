-- Scheduled reminders are visible only to the job contact they were composed for.
-- Existing job-wide portal messages keep their current visibility.
ALTER TABLE b_portal_items ADD COLUMN recipient_contact_id TEXT;
