-- Only the principal's explicitly selected clients receive original-download grants.
ALTER TABLE b_integration_clients ADD COLUMN download_originals INTEGER NOT NULL DEFAULT 0 CHECK(download_originals IN (0,1));
