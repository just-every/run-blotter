CREATE TABLE b_resolution_cases_next (
 id TEXT PRIMARY KEY,
 job_id TEXT NOT NULL UNIQUE REFERENCES b_jobs(id),
 organizer_id TEXT NOT NULL UNIQUE REFERENCES b_job_organizers(id),
 form TEXT NOT NULL CHECK(form IN ('433-A','433-F')),
 definition_version INTEGER NOT NULL,
 reviewed_by TEXT NOT NULL,
 reviewed_at TEXT NOT NULL
);
INSERT INTO b_resolution_cases_next(id,job_id,organizer_id,form,definition_version,reviewed_by,reviewed_at)
 SELECT id,job_id,organizer_id,form,definition_version,reviewed_by,reviewed_at FROM b_resolution_cases;
DROP TABLE b_resolution_cases;
ALTER TABLE b_resolution_cases_next RENAME TO b_resolution_cases;
CREATE TRIGGER b_resolution_cases_fixed BEFORE UPDATE ON b_resolution_cases
 BEGIN SELECT RAISE(ABORT,'immutable resolution case review'); END;
