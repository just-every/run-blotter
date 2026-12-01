export const transactionStatementsSql = `FROM b_files f JOIN b_requests r ON r.id=f.request_id AND r.job_id=f.job_id
  WHERE r.organizer_active=1 AND f.erased_at IS NULL AND f.content_base64 IS NOT NULL`;

export const unclassifiedStatementSql = 'NOT EXISTS(SELECT 1 FROM b_sensitive_documents d WHERE d.file_key=f.id)';

// The file ID alone is insufficient: keep the job, source hash and current custody tied to the question.
export const transactionStatementExists = (forPortal: boolean) => `EXISTS(SELECT 1 ${transactionStatementsSql}
  AND f.job_id=q.job_id AND f.id=q.statement_id AND f.sha256=q.statement_sha256
  ${forPortal ? `AND ${unclassifiedStatementSql}` : ''})`;
