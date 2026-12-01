// Native fallback only. No connector reads, transmissions or inferred filing.
import { filingFile, prepareFiling } from './deadlines';
import { decodeFile, fileStatements } from './documents';
import { documentAuthority } from './permissions';
import { atomic, audit, date, digest, Fault, guard, human, id, insist, integer, now, readableJob, rows, stmt, text, visibleJobParams, visibleJobSql, type Actor, type Data } from './model';
import { historyRow, stageOf, subOf } from './statuses';

export const TAX_STACKS = ['Lacerte', 'ProSeries', 'Drake', 'UltraTax CS', 'CCH Axcess'];
async function returnFor(db: D1Database, actor: Actor, jobId: string) {
  human(actor);
  const j = await readableJob(db, actor, jobId);
  insist(j.access === 'full', 'Job not found', 404);
  insist(await stmt(db, 'SELECT 1 FROM b_clients WHERE id=? AND erased_at IS NULL AND merged_into IS NULL', j.client_id).first(), 'Client no longer available', 404);
  const d = await stmt(db, `SELECT d.*,json_extract(r.definition,'$.form') form,json_extract(r.definition,'$.jurisdiction') jurisdiction
    FROM b_job_deadlines d JOIN b_deadline_rules r ON r.key=d.rule_key WHERE d.job_id=?`, jobId).first<Data>();
  insist(d && d.jurisdiction !== 'Firm', 'This job has no agency return obligation', 409);
  return { j, d, identity: { jobId, clientId: j.client_id, form: d.form, jurisdiction: d.jurisdiction, taxYear: Number(d.period_end.slice(0, 4)) } };
}
const savedFor = (db: D1Database, jobId: string) => stmt(db, 'SELECT * FROM b_filing_status WHERE job_id=?', jobId).first<Data>();
const latestRejection = (db: D1Database, jobId: string) =>
  stmt(db, 'SELECT position,rejected_on FROM b_filing_rejections WHERE job_id=? ORDER BY position DESC LIMIT 1', jobId).first<Data>();

export async function filingStatus(db: D1Database, actor: Actor, jobId: string) {
  const { identity } = await returnFor(db, actor, jobId);
  const records = await rows(db, `WITH acknowledgments AS (
    SELECT 'rejected' status,position,job_id,client_id,form,jurisdiction,tax_year,stack,no_status_declaration,file_id,file_sha256,
      submission_id,NULL accepted_on,rejected_on,reject_code,recorded_by acknowledgment_by,recorded_at acknowledgment_at,recorded_by,recorded_at,erased_at
    FROM b_filing_rejections WHERE job_id=?
    UNION ALL
    SELECT 'accepted',NULL,s.job_id,s.client_id,s.form,s.jurisdiction,s.tax_year,s.stack,s.no_status_declaration,s.file_id,s.file_sha256,
      d.filing_submission_id,d.filing_accepted_on,NULL,NULL,d.filing_recorded_by,d.filing_recorded_at,s.recorded_by,s.recorded_at,s.erased_at
    FROM b_filing_status s JOIN b_job_deadlines d ON d.job_id=s.job_id WHERE s.job_id=?
  )
  SELECT a.*,f.name file_name,f.erased_at file_erased_at,(${documentAuthority(actor, 'a.file_id')}) can_read
  FROM acknowledgments a JOIN b_files f ON f.id=a.file_id ORDER BY a.position IS NULL,a.position`, jobId, jobId);
  const latest = records.at(-1);
  if (!latest) return { return: identity, stacks: TAX_STACKS, source: null, status: 'no stack status recorded', acknowledgments: [] };
  insist(latest.can_read, 'Document not found', 404);
  const acknowledgments = records.filter(r => r.can_read).map(r => ({
    status: r.status, kind: 'practitioner-recorded', stack: r.stack, noStatusDeclaration: r.no_status_declaration,
    fileId: r.file_id, fileSha256: r.file_sha256, fileName: r.file_name, evidenceAvailable: !r.erased_at && !r.file_erased_at,
    submissionId: r.submission_id, acceptedOn: r.accepted_on, rejectedOn: r.rejected_on, rejectCode: r.reject_code,
    acknowledgmentRecordedBy: r.acknowledgment_by, acknowledgmentRecordedAt: r.acknowledgment_at,
    recordedBy: r.recorded_by, recordedAt: r.recorded_at,
  }));
  const source = acknowledgments.at(-1)!;
  const mappedReturn = { jobId: latest.job_id, clientId: latest.client_id, form: latest.form, jurisdiction: latest.jurisdiction, taxYear: latest.tax_year };
  return { return: mappedReturn, stacks: TAX_STACKS, status: source.evidenceAvailable ? source.status : 'acknowledgment unavailable', source, acknowledgments };
}

type ReturnContext = Awaited<ReturnType<typeof returnFor>>;

// Recheck the actor and exact return inside the write batch.
function returnGuard(db: D1Database, actor: Actor, { j, d, identity }: ReturnContext) {
  return guard(db, `EXISTS(SELECT 1 FROM b_jobs WHERE id=? AND revision=? AND ${visibleJobSql})
    AND EXISTS(SELECT 1 FROM b_clients WHERE id=? AND erased_at IS NULL AND merged_into IS NULL)
    AND EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id WHERE s.id=? AND s.operator_id=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.operator_version=o.version)
    AND EXISTS(SELECT 1 FROM b_job_deadlines d JOIN b_deadline_rules r ON r.key=d.rule_key WHERE d.job_id=? AND d.rule_key=? AND d.period_end=?
      AND json_extract(r.definition,'$.form')=? AND json_extract(r.definition,'$.jurisdiction')=?)
    AND NOT EXISTS(SELECT 1 FROM b_expiry_erasures WHERE kind='job' AND record_id=?)`,
    j.id, j.revision, ...visibleJobParams(actor), j.client_id, actor.sessionId, actor.id, Date.now(),
    j.id, d.rule_key, d.period_end, identity.form, identity.jurisdiction, j.id);
}

function writableStaff(actor: Actor) {
  insist(actor.channel === 'person' && actor.sessionId && !actor.readOnly, 'A writable staff session is required', 403);
}

/** Agency evidence can arrive after sign-off. File it on an internal request with no client upload door. */
export async function attachAcknowledgment(db: D1Database, actor: Actor, jobId: string, body: Data) {
  writableStaff(actor);
  const context = await returnFor(db, actor, jobId);
  const requestId = id(), at = now();
  const { fileId, statements } = await fileStatements(db, { id: requestId, job_id: jobId }, decodeFile(body), actor.email, 'person');
  const [check, release] = returnGuard(db, actor, context);
  await atomic(db, actor, [check, stmt(db, `INSERT INTO b_requests(id,job_id,ordinal,label,status,updated_by,updated_at,organizer_active)
    SELECT ?,?,COALESCE(MAX(ordinal),0)+1,'Agency acknowledgment','accepted',?,?,0 FROM b_requests WHERE job_id=?`, requestId, jobId, actor.email, at, jobId),
    ...statements, audit(db, actor, 'file.uploaded', fileId, 'Agency acknowledgment'), release]);
  return { id: fileId };
}

// A firm's active In progress – rework sub-status wins when offered to this work type.
const reworkSql = `SELECT id FROM b_sub_statuses
  WHERE stage='in_progress' AND lower(name)='rework' AND deleted_at IS NULL AND efile_ready=0
    AND (json_array_length(work_types)=0 OR EXISTS(SELECT 1 FROM json_each(work_types) WHERE value=?))
  ORDER BY created_at,id LIMIT 1`;

async function recordRejection(db: D1Database, actor: Actor, context: ReturnContext, body: Data, stack: string, declaration: string) {
  const { j, d, identity } = context;
  const file = await filingFile(db, actor, j.id, body.fileId);
  const submission = text(body.submissionId, 'Submission ID', 60);
  const rejected = date(body.rejectedOn, 'Rejected on'), code = text(body.rejectCode, 'Reject code', 80);
  const fingerprint = await digest(JSON.stringify([identity, stack, declaration, file.id, file.sha256, submission, rejected, code]));
  const bySubmission = () => stmt(db, 'SELECT intent_sha256,erased_at FROM b_filing_rejections WHERE job_id=? AND submission_id=?', j.id, submission).first<Data>();
  const replay = async (saved: Data) => {
    insist(!saved.erased_at && saved.intent_sha256 === fingerprint, 'This submission already has a different rejected acknowledgment', 409);
    return filingStatus(db, actor, j.id);
  };
  const saved = await bySubmission();
  if (saved) return replay(saved);
  insist(!d.filing_recorded_at, 'This return already has an accepted acknowledgment', 409);
  const latest = await latestRejection(db, j.id);
  insist(!latest || rejected >= latest.rejected_on, 'A new rejection cannot predate the preceding acknowledgment', 409);
  const sub = await stmt(db, reworkSql, j.work_type_id).first<string>('id');
  const from = { stage: stageOf(j), sub: subOf(j) }, to = { stage: 'in_progress', sub };
  const moved = from.stage !== to.stage || from.sub !== to.sub;
  const at = now(), revision = id();
  const [check, release] = returnGuard(db, actor, context);
  const [current, done] = guard(db, `EXISTS(SELECT 1 FROM b_job_deadlines WHERE job_id=? AND filing_recorded_at IS NULL)
    AND (${reworkSql}) IS ?
    AND EXISTS(SELECT 1 FROM b_files WHERE id=? AND job_id=? AND erased_at IS NULL AND sha256=?)
    AND ${documentAuthority(actor, '?')}`, j.id, j.work_type_id, sub, file.id, j.id, file.sha256, file.id, file.id);
  try {
    await atomic(db, actor, [check, current,
      stmt(db, `INSERT INTO b_filing_rejections(id,job_id,client_id,form,jurisdiction,tax_year,position,stack,no_status_declaration,file_id,file_sha256,
        submission_id,rejected_on,reject_code,intent_sha256,previous_revision,recorded_by,recorded_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        revision, j.id, identity.clientId, identity.form, identity.jurisdiction, identity.taxYear, (latest?.position ?? 0) + 1, stack, declaration,
        file.id, file.sha256, submission, rejected, code, fingerprint, j.revision, actor.email, at),
      stmt(db, `UPDATE b_jobs SET status='open',open_stage='in_progress',sub_status_id=?,revision=?,submitted_by=NULL,submitted_at=NULL,
        reviewed_by=NULL,reviewed_at=NULL,signed_off_by=NULL,signed_off_at=NULL,sign_off_note=NULL WHERE id=?`, sub, revision, j.id),
      audit(db, actor, 'deadline.filing_rejected', j.id, `${stack}: practitioner-recorded rejection`),
      ...(moved ? [historyRow(db, j.id, from, to, actor.email, at), audit(db, actor, 'deadline.filing_reopened', j.id, 'Agency rejection')] : []),
      done, release]);
  } catch (error) {
    if (error instanceof Fault && error.status === 409) {
      const winner = await bySubmission();
      if (winner) {
        await filingFile(db, actor, j.id, body.fileId);
        return replay(winner);
      }
    }
    throw error;
  }
  return filingStatus(db, actor, j.id);
}

export async function recordFallback(db: D1Database, actor: Actor, jobId: string, body: Data) {
  writableStaff(actor);
  const status = body.status === undefined ? 'accepted' : body.status;
  insist(status === 'accepted' || status === 'rejected', 'Choose accepted or rejected');
  const fields = status === 'rejected' ? ['rejectedOn', 'rejectCode'] : ['acceptedOn'];
  insist(Object.keys(body).every(key => ['jobId','clientId','form','jurisdiction','taxYear','stack','noStatus','noStatusDeclaration','fileId','submissionId','status', ...fields].includes(key)),
    'Supply only the fields for the selected acknowledgment outcome');
  const context = await returnFor(db, actor, jobId), { j, identity } = context;
  insist(body.jobId === jobId && body.clientId === identity.clientId && body.form === identity.form && body.jurisdiction === identity.jurisdiction
    && integer(body.taxYear, 'Tax year', 1900, 9999) === identity.taxYear, 'The acknowledgment must identify this exact client, form, jurisdiction and tax year', 409);
  const stack = text(body.stack, 'Tax stack', 40), declaration = text(body.noStatusDeclaration, 'Declaration that this stack exposes no status for this return', 500);
  insist(TAX_STACKS.includes(stack), 'Choose the named tax stack');
  insist(body.noStatus === true, 'Explicitly confirm this stack exposes no status for this return');
  if (status === 'rejected') return recordRejection(db, actor, context, body, stack, declaration);
  const prepared = await prepareFiling(db, actor, jobId, body, true);
  const fingerprint = await digest(JSON.stringify([identity, stack, declaration, prepared.file.id, prepared.file.sha256, prepared.submission, prepared.accepted]));
  const replay = async (saved: Data) => {
    insist(!saved.erased_at && saved.intent_sha256 === fingerprint, 'This return already has a different practitioner source mapping', 409);
    return filingStatus(db, actor, jobId);
  };
  const saved = await savedFor(db, jobId);
  if (saved) return replay(saved);
  const latest = await latestRejection(db, jobId);
  insist(!latest || prepared.accepted >= latest.rejected_on, 'Acceptance cannot predate the preceding rejection', 409);
  const [check, release] = returnGuard(db, actor, context);
  try {
    await atomic(db, actor, [check, ...prepared.statements,
      stmt(db, `INSERT INTO b_filing_status(job_id,client_id,form,jurisdiction,tax_year,stack,no_status_declaration,file_id,file_sha256,intent_sha256,recorded_by,recorded_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, jobId, j.client_id, identity.form, identity.jurisdiction, identity.taxYear, stack, declaration, prepared.file.id, prepared.file.sha256, fingerprint, actor.email, now()),
      audit(db, actor, 'deadline.filing_source_recorded', jobId, `${stack}: practitioner-recorded acknowledgment; Form ${identity.form}, ${identity.jurisdiction}, tax year ${identity.taxYear}`), release]);
  } catch (error) {
    if (error instanceof Fault && error.status === 409) {
      const winner = await savedFor(db, jobId);
      if (winner) {
        // Re-read the live file too: erasure must never be accepted as a replay.
        await prepareFiling(db, actor, jobId, body, true);
        return replay(winner);
      }
    }
    throw error;
  }
  return filingStatus(db, actor, jobId);
}
