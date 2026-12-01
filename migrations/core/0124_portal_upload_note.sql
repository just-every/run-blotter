-- Optional business instructions shown on secure upload links.
ALTER TABLE b_portal_branding ADD COLUMN upload_note TEXT NOT NULL DEFAULT '';
