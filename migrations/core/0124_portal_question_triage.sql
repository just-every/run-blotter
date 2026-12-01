-- Staff triage belongs to the existing portal question and follows its lifecycle.
ALTER TABLE b_portal_items ADD COLUMN snoozed_until TEXT;
ALTER TABLE b_portal_items ADD COLUMN triage_done_at TEXT;
ALTER TABLE b_portal_items ADD COLUMN handoff_note TEXT CHECK(handoff_note IS NULL OR length(handoff_note) BETWEEN 1 AND 1000);
CREATE INDEX b_portal_questions_owner ON b_portal_items(owner_email,created_at)
 WHERE kind='question' AND status='open' AND triage_done_at IS NULL;
