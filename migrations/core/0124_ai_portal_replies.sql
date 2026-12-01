-- Reviewed replies are addressed to one contact at the reviewed revision.
-- The review reference survives source erasure as a once-only delivery receipt.
ALTER TABLE b_portal_items ADD COLUMN recipient_contact_id TEXT;
ALTER TABLE b_portal_items ADD COLUMN recipient_contact_revision TEXT;
ALTER TABLE b_portal_items ADD COLUMN ai_reply_review_id TEXT;
CREATE UNIQUE INDEX b_portal_items_ai_reply ON b_portal_items(ai_reply_review_id) WHERE ai_reply_review_id IS NOT NULL;
