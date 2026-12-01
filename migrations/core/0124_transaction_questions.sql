-- LEDGER-002: staff-recorded statement lines and ordered, recipient-scoped evidence.
CREATE TABLE b_transaction_questions (
 id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES b_jobs(id),
 statement_id TEXT NOT NULL REFERENCES b_files(id), statement_sha256 TEXT NOT NULL,
 line_ref TEXT, posted_on TEXT NOT NULL, description TEXT,
 amount_cents INTEGER NOT NULL, currency TEXT NOT NULL CHECK(currency IN ('USD','AUD')),
 draft TEXT, prepared_by TEXT NOT NULL, prepared_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','waiting','resolved','declined')),
 declined_by TEXT, declined_at TEXT, decline_note TEXT, erased_at TEXT
);
CREATE UNIQUE INDEX b_transaction_line ON b_transaction_questions(job_id,statement_id,line_ref)
 WHERE status<>'declined';
CREATE INDEX b_transaction_job ON b_transaction_questions(job_id,status);
CREATE TABLE b_transaction_rounds (
 id TEXT PRIMARY KEY, question_id TEXT NOT NULL REFERENCES b_transaction_questions(id),
 ordinal INTEGER NOT NULL CHECK(ordinal>0), contact_id TEXT NOT NULL REFERENCES b_client_contacts(id),
 prompt TEXT, sent_by TEXT NOT NULL, sent_at TEXT NOT NULL,
 answer TEXT, answered_at TEXT,
 receipt_name TEXT, receipt_mime TEXT, receipt_size INTEGER, receipt_sha256 TEXT, receipt_base64 TEXT,
 decision TEXT CHECK(decision IN ('more','resolve')), decision_note TEXT, decided_by TEXT, decided_at TEXT,
 UNIQUE(question_id,ordinal)
);
CREATE INDEX b_transaction_contact ON b_transaction_rounds(contact_id,question_id);
CREATE TRIGGER b_transaction_signoff BEFORE UPDATE OF status,reviewed_at ON b_jobs
 WHEN (NEW.status='signed_off' OR (NEW.reviewed_at IS NOT NULL AND OLD.reviewed_at IS NULL))
 AND EXISTS(SELECT 1 FROM b_transaction_questions WHERE job_id=NEW.id AND status IN ('draft','waiting'))
 BEGIN SELECT RAISE(ABORT,'transaction evidence requires reviewer judgment before sign-off'); END;
