-- Filing review clears one version of the work. Only a status move can carry
-- that clearance forward to a new job revision.
ALTER TABLE b_jobs ADD COLUMN efile_reviewed_revision TEXT;

DROP VIEW b_efile_ready;
CREATE VIEW b_efile_ready AS
SELECT e.job_id FROM b_efile_current_signatures e JOIN b_jobs j ON j.id=e.job_id
WHERE j.status='open' AND j.efile_reviewed_revision=j.revision
  AND e.reviewed_submission=j.submitted_at AND e.reviewed_by<>j.preparer_email AND e.reviewed_by<>j.submitted_by;

CREATE TRIGGER b_efile_clear_status AFTER UPDATE OF efile_reviewed_revision,revision ON b_jobs
WHEN NEW.status='open' AND NEW.sub_status_id=NEW.efile_ready_sub_status
  AND NEW.efile_reviewed_revision IS NOT NEW.revision
BEGIN
  UPDATE b_jobs SET sub_status_id=NULL,efile_ready_sub_status=NULL,efile_reviewed_revision=NULL WHERE id=NEW.id;
  INSERT INTO b_job_status_history(id,job_id,from_stage,from_sub_status_id,to_stage,by,at)
  VALUES('efile-'||lower(hex(randomblob(16))),NEW.id,NEW.open_stage,NEW.sub_status_id,NEW.open_stage,
    'Form 8879 clearance expired',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

-- Requests can change without changing the job revision.
CREATE TRIGGER b_efile_request_changed AFTER UPDATE OF status,organizer_active ON b_requests
WHEN NEW.status IS NOT OLD.status OR NEW.organizer_active IS NOT OLD.organizer_active
BEGIN
  UPDATE b_jobs SET efile_reviewed_revision=NULL
  WHERE id=NEW.job_id AND status='open' AND efile_reviewed_revision IS NOT NULL;
END;

CREATE TRIGGER b_efile_file_added AFTER INSERT ON b_files
BEGIN
  UPDATE b_jobs SET efile_reviewed_revision=NULL
  WHERE id=NEW.job_id AND status='open' AND efile_reviewed_revision IS NOT NULL;
END;

CREATE TRIGGER b_efile_contact_changed AFTER UPDATE OF revision,active,authorized,signer,client_id ON b_client_contacts
WHEN NEW.revision IS NOT OLD.revision OR NEW.active IS NOT OLD.active OR NEW.authorized IS NOT OLD.authorized
  OR NEW.signer IS NOT OLD.signer OR NEW.client_id IS NOT OLD.client_id
BEGIN
  UPDATE b_jobs SET efile_reviewed_revision=NULL
  WHERE status='open' AND efile_reviewed_revision IS NOT NULL AND id IN (
    SELECT a.job_id FROM b_efile_authorizations a,json_each(a.roster) s
    WHERE a.client_id=OLD.client_id AND json_extract(s.value,'$.contactId')=OLD.id
  );
END;

CREATE TRIGGER b_efile_client_changed AFTER UPDATE OF lifecycle,merged_into,erased_at ON b_clients
WHEN NEW.lifecycle<>'active' OR NEW.merged_into IS NOT NULL OR NEW.erased_at IS NOT NULL
BEGIN
  UPDATE b_jobs SET efile_reviewed_revision=NULL
  WHERE client_id=NEW.id AND status='open' AND efile_reviewed_revision IS NOT NULL;
END;

CREATE TRIGGER b_efile_pdf_expired AFTER UPDATE OF erased_at ON b_efile_signed_pdfs
WHEN NEW.erased_at IS NOT NULL AND OLD.erased_at IS NULL
  AND NEW.version=(SELECT max(version) FROM b_efile_signed_pdfs WHERE authorization_id=NEW.authorization_id)
BEGIN
  UPDATE b_jobs SET efile_reviewed_revision=NULL
  WHERE id=(SELECT job_id FROM b_efile_authorizations WHERE id=NEW.authorization_id)
    AND status='open' AND efile_reviewed_revision IS NOT NULL;
END;

-- Any readiness recorded before this migration needs a fresh filing review.
UPDATE b_jobs SET efile_reviewed_revision=NULL
WHERE status='open' AND sub_status_id=efile_ready_sub_status;
