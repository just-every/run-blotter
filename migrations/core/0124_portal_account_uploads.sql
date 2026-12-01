-- Keep signed-in staging private to the account, even when a reminder link rotates.
-- Existing staff and emailed-link uploads have no portal account.
ALTER TABLE b_document_uploads ADD COLUMN portal_account_id TEXT REFERENCES b_portal_accounts(id);
CREATE INDEX b_document_uploads_account ON b_document_uploads(portal_account_id,request_id,expires_at) WHERE portal_account_id IS NOT NULL;
