-- Rejections precede the terminal acceptance already stored in b_job_deadlines.
-- Keeping each rejection separate preserves its evidence and exact replay intent.
CREATE TABLE b_filing_rejections (
 id TEXT PRIMARY KEY,
 job_id TEXT NOT NULL REFERENCES b_jobs(id),
 client_id TEXT NOT NULL REFERENCES b_clients(id),
 form TEXT NOT NULL,
 jurisdiction TEXT NOT NULL,
 tax_year INTEGER NOT NULL,
 position INTEGER NOT NULL,
 stack TEXT NOT NULL CHECK(stack IN ('Lacerte','ProSeries','Drake','UltraTax CS','CCH Axcess')),
 no_status_declaration TEXT,
 file_id TEXT NOT NULL REFERENCES b_files(id),
 file_sha256 TEXT NOT NULL,
 submission_id TEXT NOT NULL,
 rejected_on TEXT NOT NULL,
 reject_code TEXT,
 intent_sha256 TEXT,
 previous_revision TEXT NOT NULL,
 recorded_by TEXT NOT NULL,
 recorded_at TEXT NOT NULL,
 erased_at TEXT,
 UNIQUE(job_id,submission_id),
 UNIQUE(job_id,position)
);

-- A freshly recorded rejection permits exactly its revision's reopen, with the
-- existing due date and provenance. A replay can never authorize a second move.
DROP TRIGGER b_jobs_transition;
DROP TRIGGER b_jobs_signed_off;
CREATE TRIGGER b_jobs_transition BEFORE UPDATE OF status ON b_jobs
 WHEN NEW.status<>OLD.status AND NOT (
  (OLD.status='open' AND NEW.status='review') OR
  (OLD.status='review' AND NEW.status IN ('open','signed_off')) OR
  (OLD.status='signed_off' AND NEW.status='open' AND NEW.open_stage='in_progress' AND NEW.client_id IS OLD.client_id
   AND NEW.due_date IS OLD.due_date AND NEW.due_note IS OLD.due_note
   AND EXISTS(SELECT 1 FROM b_filing_rejections r WHERE r.id=NEW.revision AND r.job_id=OLD.id AND r.previous_revision=OLD.revision AND r.erased_at IS NULL))
 )
 BEGIN SELECT RAISE(ABORT,'invalid job transition'); END;
CREATE TRIGGER b_jobs_signed_off BEFORE UPDATE ON b_jobs
 WHEN OLD.status='signed_off' AND NEW.client_id IS OLD.client_id AND NOT (
  NEW.status='open' AND NEW.open_stage='in_progress' AND NEW.due_date IS OLD.due_date AND NEW.due_note IS OLD.due_note
  AND EXISTS(SELECT 1 FROM b_filing_rejections r WHERE r.id=NEW.revision AND r.job_id=OLD.id AND r.previous_revision=OLD.revision AND r.erased_at IS NULL)
 )
 BEGIN SELECT RAISE(ABORT,'signed-off jobs are immutable'); END;
