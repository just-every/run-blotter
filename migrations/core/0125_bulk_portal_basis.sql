-- A rule-based notice must keep the exact engagement it was previewed for.
-- Older queued portal previews without this reference need a fresh preview.
ALTER TABLE b_bulk_recipients ADD COLUMN portal_rule_id TEXT;
