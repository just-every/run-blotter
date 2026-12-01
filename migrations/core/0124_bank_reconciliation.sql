-- READY-001: one workpaper per job, with references to originals in file custody.
CREATE UNIQUE INDEX b_files_job_id ON b_files(job_id,id);
CREATE TABLE b_bank_reconciliations(
 job_id TEXT NOT NULL PRIMARY KEY REFERENCES b_jobs(id),
 statement_file_id TEXT NOT NULL,
 ledger_file_id TEXT NOT NULL,
 statement_cents INTEGER,
 ledger_cents INTEGER,
 outstanding_checks_cents INTEGER,
 deposits_in_transit_cents INTEGER,
 prepared_by TEXT NOT NULL,
 prepared_at TEXT NOT NULL,
 erased_at TEXT,
 FOREIGN KEY(job_id,statement_file_id) REFERENCES b_files(job_id,id),
 FOREIGN KEY(job_id,ledger_file_id) REFERENCES b_files(job_id,id),
 CHECK(statement_file_id<>ledger_file_id),
 CHECK(CASE WHEN erased_at IS NULL THEN
   statement_cents IS NOT NULL AND ledger_cents IS NOT NULL AND
   outstanding_checks_cents IS NOT NULL AND deposits_in_transit_cents IS NOT NULL
 ELSE statement_cents IS NULL AND ledger_cents IS NULL AND
   outstanding_checks_cents IS NULL AND deposits_in_transit_cents IS NULL END)
);
