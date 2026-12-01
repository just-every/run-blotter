-- NOTICE-002: retain the precise letter and evidence selection reviewed for each response.
CREATE TABLE b_notice_responses (
 id TEXT PRIMARY KEY,
 notice_id TEXT NOT NULL REFERENCES b_notices(id),
 version INTEGER NOT NULL CHECK(version>0),
 letter TEXT NOT NULL CHECK(length(letter) BETWEEN 1 AND 8000),
 evidence TEXT NOT NULL CHECK(json_valid(evidence) AND json_type(evidence)='array' AND json_array_length(evidence)<=10),
 drafted_by TEXT NOT NULL,
 drafted_at TEXT NOT NULL,
 approved_by TEXT,
 approved_at TEXT,
 letter_base64 TEXT,
 UNIQUE(notice_id,version),
 CHECK((approved_by IS NULL AND approved_at IS NULL AND letter_base64 IS NULL)
    OR (approved_by IS NOT NULL AND approved_by<>drafted_by AND approved_at IS NOT NULL AND letter_base64 IS NOT NULL))
);

CREATE TRIGGER b_notice_responses_immutable BEFORE UPDATE ON b_notice_responses
WHEN OLD.approved_at IS NOT NULL OR NEW.id IS NOT OLD.id OR NEW.notice_id IS NOT OLD.notice_id
 OR NEW.version IS NOT OLD.version OR NEW.letter IS NOT OLD.letter OR NEW.evidence IS NOT OLD.evidence
 OR NEW.drafted_by IS NOT OLD.drafted_by OR NEW.drafted_at IS NOT OLD.drafted_at
BEGIN SELECT RAISE(ABORT,'notice response versions are immutable'); END;
