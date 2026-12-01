-- Source identifiers belong to a native job and follow it through client merges.
-- The digest stays as a replay fence after client erasure drops the source ID.
CREATE TABLE b_karbon_work_sources(
 source_digest TEXT PRIMARY KEY,
 source_id TEXT,
 row_digest TEXT,
 review_digest TEXT,
 job_id TEXT NOT NULL UNIQUE REFERENCES b_jobs(id),
 CHECK ((source_id IS NULL AND row_digest IS NULL AND review_digest IS NULL)
     OR (source_id IS NOT NULL AND row_digest IS NOT NULL AND review_digest IS NOT NULL))
);
