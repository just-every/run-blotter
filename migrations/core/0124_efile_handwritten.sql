-- Returned PDFs are versioned. Verification and review attach to one exact copy.
CREATE TABLE b_efile_signed_pdfs (
  id TEXT PRIMARY KEY,
  authorization_id TEXT NOT NULL REFERENCES b_efile_authorizations(id),
  version INTEGER NOT NULL CHECK(version>0),
  file_name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  signed_base64 TEXT,
  attached_by TEXT NOT NULL,
  attached_at TEXT NOT NULL,
  verifications TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(verifications) AND json_array_length(verifications)<=2),
  reviewed_submission TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  erased_at TEXT,
  UNIQUE(authorization_id,version),
  CHECK((signed_base64 IS NULL)=(erased_at IS NOT NULL))
);

CREATE TRIGGER b_efile_signed_pdf_immutable BEFORE UPDATE ON b_efile_signed_pdfs
WHEN NEW.id IS NOT OLD.id OR NEW.authorization_id IS NOT OLD.authorization_id OR NEW.version IS NOT OLD.version
  OR NEW.sha256 IS NOT OLD.sha256 OR NEW.attached_by IS NOT OLD.attached_by OR NEW.attached_at IS NOT OLD.attached_at
  OR (NEW.erased_at IS NULL AND (NEW.signed_base64 IS NOT OLD.signed_base64 OR NEW.file_name IS NOT OLD.file_name))
  OR (OLD.erased_at IS NOT NULL AND (NEW.erased_at IS NOT OLD.erased_at OR NEW.verifications<>'[]'))
BEGIN SELECT RAISE(ABORT,'immutable signed e-file PDF'); END;

-- Restored evidence is custody only. Only the latest PDF, with the current
-- spouse roster and original, can qualify for a live review or status move.
CREATE VIEW b_efile_current_signatures AS
SELECT a.job_id, p.id, p.reviewed_submission, p.reviewed_by
FROM b_efile_authorizations a
JOIN b_jobs j ON j.id=a.job_id AND j.client_id=a.client_id
JOIN b_clients c ON c.id=a.client_id AND c.lifecycle='active' AND c.erased_at IS NULL AND c.merged_into IS NULL
JOIN b_files f ON f.id=a.file_id AND f.job_id=a.job_id AND f.sha256=a.file_sha256 AND f.erased_at IS NULL AND f.content_base64 IS NOT NULL
JOIN b_job_deadlines d ON d.job_id=j.id AND substr(d.period_end,1,4)=CAST(a.tax_year AS TEXT)
JOIN b_deadline_rules r ON r.key=d.rule_key AND json_extract(r.definition,'$.form')='1040' AND json_extract(r.definition,'$.jurisdiction')='US'
JOIN b_efile_signed_pdfs p ON p.authorization_id=a.id
  AND p.version=(SELECT max(version) FROM b_efile_signed_pdfs WHERE authorization_id=a.id)
WHERE a.restored=0 AND a.erased_at IS NULL AND a.original_base64 IS NOT NULL AND p.erased_at IS NULL
  AND json_array_length(a.roster)=2
  AND NOT EXISTS(SELECT 1 FROM json_each(a.roster) s WHERE NOT EXISTS(
    SELECT 1 FROM b_client_contacts k WHERE k.id=json_extract(s.value,'$.contactId')
    AND k.client_id=a.client_id AND k.revision=json_extract(s.value,'$.revision') AND k.active=1 AND k.authorized=1 AND k.signer=1
  ) OR NOT EXISTS(
    SELECT 1 FROM json_each(p.verifications) v WHERE json_extract(v.value,'$.contactId')=json_extract(s.value,'$.contactId')
  ));

CREATE VIEW b_efile_ready AS
SELECT e.job_id FROM b_efile_current_signatures e JOIN b_jobs j ON j.id=e.job_id
WHERE e.reviewed_submission=j.submitted_at AND e.reviewed_by<>j.preparer_email AND e.reviewed_by<>j.submitted_by;

-- Mark protected status entries so an archive can clear the live designation
-- while keeping the recorded transition in status history.
ALTER TABLE b_jobs ADD COLUMN efile_ready_sub_status TEXT;
DROP TRIGGER b_efile_ready_move;
CREATE TRIGGER b_efile_ready_move BEFORE UPDATE OF sub_status_id ON b_jobs
WHEN NEW.sub_status_id IS NOT OLD.sub_status_id
  AND EXISTS(SELECT 1 FROM b_sub_statuses WHERE id=NEW.sub_status_id AND efile_ready=1)
  AND (NEW.efile_ready_sub_status IS NOT NEW.sub_status_id OR NOT EXISTS(SELECT 1 FROM b_efile_ready WHERE job_id=NEW.id))
BEGIN SELECT RAISE(ABORT,'invalid job transition: Form 8879 verification and independent review required'); END;

-- A receipt date may arrive after collection. Until then, keep the return PDF
-- on hold. Once known, use the latest receipt or recorded return due date.
CREATE VIEW b_efile_pdf_retention AS
SELECT p.id,a.id authorization_id,a.job_id,a.client_id,a.file_id,a.tax_year,
  CASE WHEN d.filing_accepted_on IS NOT NULL THEN max(d.filing_accepted_on,j.due_date,d.original_due,
    coalesce(d.relief_due,d.original_due),coalesce(CASE WHEN d.extension_recorded_at IS NOT NULL THEN d.extension_due END,d.original_due))
  END AS clock
FROM b_efile_signed_pdfs p JOIN b_efile_authorizations a ON a.id=p.authorization_id
JOIN b_jobs j ON j.id=a.job_id LEFT JOIN b_job_deadlines d ON d.job_id=a.job_id
WHERE p.erased_at IS NULL;

-- Keep the existing confirmation journal and its custody guard.
ALTER TABLE b_expiry_erasures RENAME TO b_expiry_erasures_pre_efile;
CREATE TABLE b_expiry_erasures(
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('job','engagement','export','invoice','signature','efile_auth')),
  record_id TEXT NOT NULL, client_id TEXT REFERENCES b_clients(id),
  reason TEXT NOT NULL CHECK(reason<>''), confirmed_by TEXT NOT NULL, confirmed_at TEXT NOT NULL,
  counts TEXT NOT NULL CHECK(json_valid(counts)), journal_epoch INTEGER NOT NULL,
  UNIQUE(kind,record_id)
);
INSERT INTO b_expiry_erasures SELECT * FROM b_expiry_erasures_pre_efile;
DROP TABLE b_expiry_erasures_pre_efile;
CREATE TRIGGER b_agent_door_expiry BEFORE INSERT ON b_expiry_erasures
WHEN EXISTS(SELECT 1 FROM b_agent_door_custody WHERE retained=1)
BEGIN SELECT RAISE(ABORT,'agent evidence custody hold: retention expiry requires atomic retained-artifact redaction'); END;
