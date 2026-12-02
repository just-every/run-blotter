import { staffDownload } from './document-shares';
// Tax notices and resolution work (DUE-002): open a notice from a client
// document filed on a job, verify its response date, assign a practitioner,
// and keep an append-only timeline of research, client questions, agency
// contact, responses, follow-ups, transcripts and receipts until it closes with
// a recorded outcome. Blotter tracks the work; it gives no tax advice.
import { decodeFile } from './documents';
import { agencyContactAuthority } from './authorizations';
import { eligible } from './jobs';
import { noticeHandoff, printNoticeLetter } from './notice-response-files';
import { clientAuthority, documentAuthority, requireDocument } from './permissions';
import { base64, unbase64 } from './signatures-pdf';
import { atomic, audit, date, digest, Fault, guard, human, id, insist, job, need, now, optional, rows, stmt, text, type Actor, type Data } from './model';

const KINDS = ['research', 'client_question', 'agency_contact', 'response_submitted', 'follow_up', 'transcript', 'receipt', 'note'] as const;
/** Evidence that can back an acknowledged resolution: a file on one of these entries. */
const EVIDENCE = ['receipt', 'agency_contact', 'transcript', 'response_submitted'];

async function practitioner(db: D1Database, value: unknown) {
  const address = text(value, 'Assigned practitioner', 254).toLowerCase();
  insist(await eligible(db, address, ['preparer', 'reviewer']), 'The assigned practitioner must be an active practice member');
  return address;
}

export async function openNotice(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer');
  const file = await stmt(db, 'SELECT * FROM b_files WHERE id=?', text(body.fileId, 'Notice file')).first<Data>();
  insist(file, 'File not found', 404);
  const j = await job(db, actor, file.job_id);
  await requireDocument(db, actor, file.id);
  insist(['federal', 'state'].includes(body.jurisdiction), 'Choose federal or state');
  const n = {
    id: id(), agency: text(body.agency, 'Agency', 120), noticeType: text(body.noticeType, 'Notice type', 60), taxPeriod: text(body.taxPeriod, 'Tax period', 40),
    noticeDate: date(body.noticeDate, 'Notice date'), responseDue: date(body.responseDue, 'Respond by'), assignee: await practitioner(db, body.assigneeEmail),
    authorization: optional(body.authorization, 'Authorization on file', 300), plan: optional(body.plan, 'Resolution plan', 4000),
  };
  insist(n.responseDue >= n.noticeDate, 'The response date is before the notice date');
  await atomic(db, actor, [
    stmt(db, `INSERT INTO b_notices(id,client_id,job_id,source_file_id,agency,jurisdiction,notice_type,tax_period,notice_date,response_due,assignee_email,authorization,plan,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, n.id, j.client_id, j.id, file.id, n.agency, body.jurisdiction, n.noticeType, n.taxPeriod, n.noticeDate, n.responseDue, n.assignee, n.authorization, n.plan, actor.email, now()),
    audit(db, actor, 'notice.opened', n.id, `${n.agency} ${n.noticeType} ${n.taxPeriod}, respond by ${n.responseDue}, assigned to ${n.assignee}`)]);
  return noticeDetail(db, actor, n.id);
}

/** The principal, reviewers, the assigned practitioner and anyone who sees the notice's job. */
async function visible(db: D1Database, actor: Actor, noticeId: string) {
  const n = await stmt(db, 'SELECT * FROM b_notices WHERE id=?', noticeId).first<Data>();
  insist(n, 'Notice not found', 404);
  insist(await stmt(db, `SELECT 1 WHERE ${clientAuthority(actor, '?')}`, n.client_id).first(), 'Notice not found', 404);
  if (n.assignee_email !== actor.email) await job(db, actor, n.job_id).catch(() => { throw new Fault('Notice not found', 404); });
  return n;
}
const open = (n: Data) => insist(n.status === 'open', 'This notice is closed', 409);

export async function notices(db: D1Database, actor: Actor) {
  const lead = actor.role !== 'preparer';
  return rows(db, `SELECT n.id,n.agency,n.jurisdiction,n.notice_type,n.tax_period,n.response_due,n.due_verified_at,n.assignee_email,n.status,n.outcome,c.name client,
      (SELECT MIN(follow_up_on) FROM b_notice_events e WHERE e.notice_id=n.id AND e.kind='follow_up' AND e.follow_up_on>=date('now')) next_follow_up
    FROM b_notices n JOIN b_clients c ON c.id=n.client_id JOIN b_jobs ON b_jobs.id=n.job_id
    WHERE (? OR n.assignee_email=? OR b_jobs.preparer_email=?) AND ${clientAuthority(actor, 'n.client_id')}
    ORDER BY n.status='closed',n.response_due`, lead ? 1 : 0, actor.email, actor.email);
}

export async function noticeDetail(db: D1Database, actor: Actor, noticeId: string) {
  const n = await visible(db, actor, noticeId);
  return {
    notice: n, client: await stmt(db, 'SELECT id,name FROM b_clients WHERE id=?', n.client_id).first<Data>(),
    source: await stmt(db, `SELECT f.id,f.name,f.uploaded_by,f.channel,f.uploaded_at FROM b_files f WHERE f.id=? AND ${documentAuthority(actor, 'f.id')}`, n.source_file_id).first<Data>(),
    events: await rows(db, `WITH events AS (
      SELECT e.id,e.kind,e.note,e.result,e.follow_up_on,e.file_name,e.file_size,e.file_sha256,e.by_email,e.at,e.rowid,
        ${documentAuthority(actor, "'notice:'||e.id")} can_read_file FROM b_notice_events e WHERE e.notice_id=?
    ) SELECT id,kind,note,result,follow_up_on,CASE WHEN can_read_file THEN file_name END file_name,
      CASE WHEN can_read_file THEN file_size END file_size,CASE WHEN can_read_file THEN file_sha256 END file_sha256,by_email,at
      FROM events ORDER BY at,rowid`, n.id),
  };
}

/** A person checks the response date against the notice itself; a corrected date is recorded. */
export async function verifyDeadline(db: D1Database, actor: Actor, noticeId: string, body: Data) {
  human(actor);
  const n = await visible(db, actor, noticeId); open(n);
  const due = date(body.responseDue, 'Respond by');
  insist(due >= n.notice_date, 'The response date is before the notice date');
  await atomic(db, actor, [
    stmt(db, "UPDATE b_notices SET response_due=?,due_verified_by=?,due_verified_at=? WHERE id=? AND status='open'", due, actor.email, now(), n.id),
    audit(db, actor, 'notice.deadline_verified', n.id, due === n.response_due ? `confirmed ${due}` : `corrected ${n.response_due} to ${due}`)]);
  return noticeDetail(db, actor, n.id);
}

export async function updateNotice(db: D1Database, actor: Actor, noticeId: string, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer');
  const n = await visible(db, actor, noticeId); open(n);
  const assignee = body.assigneeEmail === undefined ? n.assignee_email : await practitioner(db, body.assigneeEmail);
  const authorization = body.authorization === undefined ? n.authorization : optional(body.authorization, 'Authorization on file', 300);
  const plan = body.plan === undefined ? n.plan : optional(body.plan, 'Resolution plan', 4000);
  await atomic(db, actor, [
    stmt(db, "UPDATE b_notices SET assignee_email=?,authorization=?,plan=? WHERE id=? AND status='open'", assignee, authorization, plan, n.id),
    audit(db, actor, 'notice.updated', n.id, `assigned to ${assignee}; authorization: ${authorization || 'none'}`)]);
  return noticeDetail(db, actor, n.id);
}

/** One timeline entry. Responses record their result; follow-ups their date; transcripts and receipts their file. */
export async function addNoticeEvent(db: D1Database, actor: Actor, noticeId: string, body: Data) {
  human(actor);
  const n = await visible(db, actor, noticeId); open(n);
  const kind = body.kind;
  insist(KINDS.includes(kind), 'Choose what happened');
  // AUTHZ-001: the recorded authorization must cover the form and the notice year.
  const authorization = kind === 'agency_contact' ? await agencyContactAuthority(db, n, body.taxForm) : null;
  const live = authorization ? guard(db, "EXISTS(SELECT 1 FROM b_authorizations WHERE id=? AND revision=? AND status='recorded')", authorization.id, authorization.revision) : [];
  const note = `${kind === 'agency_contact' ? `Form ${body.taxForm}: ` : ''}${text(body.note, 'Note', 4000)}`;
  const result = kind === 'response_submitted' ? body.result : null;
  insist(kind !== 'response_submitted' || ['pending', 'failed', 'accepted'].includes(result), 'Record whether the response is pending, failed or accepted');
  const followUp = kind === 'follow_up' ? date(body.followUpOn, 'Follow up on') : null;
  const file = body.file ? decodeFile(body.file) : null;
  insist(!['transcript', 'receipt'].includes(kind) || file, 'Attach the transcript or receipt file');
  const eventId = id();
  const [stillOpen, done] = guard(db, "EXISTS(SELECT 1 FROM b_notices WHERE id=? AND status='open')", n.id);
  await atomic(db, actor, [
    stillOpen, ...live.slice(0, 1),
    stmt(db, `INSERT INTO b_notice_events(id,notice_id,kind,note,result,follow_up_on,file_name,file_mime,file_size,file_sha256,file_base64,by_email,at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      eventId, n.id, kind, note, result, followUp, file?.name ?? null, file?.mime ?? null, file?.bytes.length ?? null, file ? await digest(file.bytes) : null, file?.encoded ?? null, actor.email, now()),
    audit(db, actor, `notice.${kind}`, n.id, result ? `${result}: ${note}` : note), ...live.slice(1), done]);
  return { id: eventId, kind, result, followUpOn: followUp };
}

export async function noticeFile(db: D1Database, actor: Actor, noticeId: string, eventId: string) {
  const n = await visible(db, actor, noticeId);
  const e = await stmt(db, 'SELECT file_name name,file_mime mime,file_base64 content_base64 FROM b_notice_events WHERE id=? AND notice_id=?', eventId, n.id).first<Data>();
  insist(e?.content_base64, 'This entry has no file', 404);
  return staffDownload(db,actor,'notice:'+eventId);
}

const responseFields = 'id,version,letter,evidence,drafted_by,drafted_at,approved_by,approved_at';
const latestResponseSql = 'SELECT id FROM b_notice_responses WHERE notice_id=? ORDER BY version DESC LIMIT 1';
const responseScopeSql = (actor: Actor) => `SELECT 1 FROM b_notices n
  JOIN b_jobs j ON j.id=n.job_id AND j.client_id=n.client_id JOIN b_clients c ON c.id=n.client_id
  WHERE n.id=? AND c.erased_at IS NULL AND ${clientAuthority(actor, 'n.client_id')}
    AND (? IN ('owner','reviewer') OR n.assignee_email=?)`;
const responseScopeParams = (actor: Actor, noticeId: string) => [noticeId, actor.role, actor.email];

async function responseNotice(db: D1Database, actor: Actor, noticeId: string) {
  human(actor); need(actor, 'owner', 'reviewer', 'preparer');
  const n = await visible(db, actor, noticeId);
  insist(await stmt(db, responseScopeSql(actor), ...responseScopeParams(actor, noticeId)).first(), 'Notice response not found', 404);
  return n;
}

const noticeEvidenceSql = (actor: Actor) => `e.notice_id=? AND e.file_base64 IS NOT NULL
  AND ${documentAuthority(actor, "'notice:'||e.id")}`;
const selectedEvidenceSql = (actor: Actor) => `FROM b_notice_events e JOIN json_each(?) chosen ON chosen.value=e.id
  WHERE ${noticeEvidenceSql(actor)}`;
const evidenceAvailableSql = (actor: Actor) => `(SELECT count(*) ${selectedEvidenceSql(actor)})=?`;
function savedResponse(response: Data | undefined, available: Set<string>) {
  if (!response) return null;
  const evidence: string[] = JSON.parse(response.evidence);
  const canRead = evidence.every(id => available.has(id));
  return { ...response, letter: canRead ? response.letter : null, evidence: evidence.filter(id => available.has(id)), canRead };
}

export async function noticeResponses(db: D1Database, actor: Actor, noticeId: string) {
  const n = await responseNotice(db, actor, noticeId);
  const [scope, latest, approved, options] = await db.batch<Data>([
    stmt(db, responseScopeSql(actor), ...responseScopeParams(actor, n.id)),
    stmt(db, `SELECT ${responseFields} FROM b_notice_responses WHERE id=(${latestResponseSql})`, n.id),
    stmt(db, `SELECT ${responseFields} FROM b_notice_responses
      WHERE notice_id=? AND approved_at IS NOT NULL ORDER BY version DESC LIMIT 1`, n.id),
    stmt(db, `SELECT e.id,e.kind,e.file_name FROM b_notice_events e WHERE ${noticeEvidenceSql(actor)} ORDER BY e.at,e.rowid`, n.id),
  ]);
  insist(scope.results.length, 'Notice response not found', 404);
  const evidenceOptions = options.results;
  const available = new Set<string>(evidenceOptions.map(file => file.id));
  return { latest: savedResponse(latest.results[0], available), approved: savedResponse(approved.results[0], available), evidenceOptions };
}

export async function draftNoticeResponse(db: D1Database, actor: Actor, noticeId: string, body: Data) {
  const n = await responseNotice(db, actor, noticeId); open(n);
  insist(n.assignee_email === actor.email, 'Only the assigned practitioner drafts a notice response', 403);
  const letter = text(body.letter, 'Response letter', 8000).replace(/\r\n?/g, '\n').replaceAll('\t', '    ');
  insist(letter.length <= 8000, 'The response letter must fit within 8,000 characters');
  insist(Array.isArray(body.evidence) && body.evidence.length <= 10, 'Choose up to ten supporting files from this notice');
  const evidence = [...new Set<string>(body.evidence.map((value: unknown) => text(value, 'Evidence entry', 100)))];
  const selection = JSON.stringify(evidence), previousId = body.previousId === null ? null : text(body.previousId, 'Previous response version', 100);
  insist(await stmt(db, `SELECT 1 WHERE ${evidenceAvailableSql(actor)}`, selection, n.id, evidence.length).first(),
    'Choose supporting files you can access from this notice', 404);
  const [check, release] = guard(db, `EXISTS(${responseScopeSql(actor)} AND n.status='open' AND n.assignee_email=?)
    AND (${latestResponseSql}) IS ? AND ${evidenceAvailableSql(actor)}`,
    ...responseScopeParams(actor, n.id), actor.email, n.id, previousId, selection, n.id, evidence.length);
  const responseId = id();
  await atomic(db, actor, [check,
    stmt(db, `INSERT INTO b_notice_responses(id,notice_id,version,letter,evidence,drafted_by,drafted_at)
      SELECT ?,?,COALESCE(MAX(version),0)+1,?,?,?,? FROM b_notice_responses WHERE notice_id=?`,
      responseId, n.id, letter, selection, actor.email, now(), n.id),
    audit(db, actor, 'notice.response_drafted', n.id, responseId), release]);
  return noticeResponses(db, actor, n.id);
}

export async function approveNoticeResponse(db: D1Database, actor: Actor, noticeId: string, responseId: string) {
  const n = await responseNotice(db, actor, noticeId); open(n);
  need(actor, 'owner', 'reviewer');
  const r = await stmt(db, `SELECT ${responseFields} FROM b_notice_responses WHERE notice_id=? AND id=?`, n.id, responseId).first<Data>();
  insist(r, 'Notice response version not found', 404);
  insist(r.drafted_by !== actor.email, 'Another reviewer or the principal must approve this response', 403);
  insist(!r.approved_at, 'This version is already approved', 409);
  const evidenceCount = JSON.parse(r.evidence).length;
  insist(await stmt(db, `SELECT 1 WHERE ${evidenceAvailableSql(actor)}`, r.evidence, n.id, evidenceCount).first(),
    'The selected supporting files must be available to the approver', 409);
  const pdf = await printNoticeLetter(r.letter);
  const [check, release] = guard(db, `EXISTS(${responseScopeSql(actor)} AND n.status='open')
    AND (${latestResponseSql})=? AND EXISTS(SELECT 1 FROM b_notice_responses WHERE id=? AND approved_at IS NULL)
    AND ${evidenceAvailableSql(actor)}`,
    ...responseScopeParams(actor, n.id), n.id, r.id, r.id, r.evidence, n.id, evidenceCount);
  await atomic(db, actor, [check,
    stmt(db, 'UPDATE b_notice_responses SET approved_by=?,approved_at=?,letter_base64=? WHERE id=?',
      actor.email, now(), base64(pdf), r.id),
    audit(db, actor, 'notice.response_approved', n.id, r.id), release]);
  return noticeResponses(db, actor, n.id);
}

export async function downloadNoticeResponse(db: D1Database, actor: Actor, noticeId: string, responseId: string, format: string) {
  const n = await responseNotice(db, actor, noticeId);
  insist(format === 'letter' || format === 'packet', 'Choose a printable letter or handoff packet', 404);
  const r = await stmt(db, 'SELECT * FROM b_notice_responses WHERE notice_id=? AND id=? AND approved_at IS NOT NULL', n.id, responseId).first<Data>();
  insist(r, 'Approved notice response not found', 404);
  const evidenceCount = JSON.parse(r.evidence).length;
  const [check, release] = guard(db, `EXISTS(${responseScopeSql(actor)})
    AND EXISTS(SELECT 1 FROM b_notice_responses WHERE id=? AND approved_at IS NOT NULL) AND ${evidenceAvailableSql(actor)}`,
    ...responseScopeParams(actor, n.id), r.id, r.evidence, n.id, evidenceCount);
  const packet = format === 'packet';
  const evidence = packet ? await rows(db, `SELECT e.file_name,e.file_mime,e.file_sha256,e.file_base64
    ${selectedEvidenceSql(actor)} ORDER BY chosen.key`, r.evidence, n.id) : [];
  if (packet) insist(evidence.length === evidenceCount, 'A supporting file is unavailable for this approved response', 409);
  const letter = unbase64(r.letter_base64);
  const bytes = packet ? await noticeHandoff(letter, evidence, r.version, r.approved_at) : letter;
  await atomic(db, actor, [check, audit(db, actor, 'notice.response_downloaded', n.id, `${r.id}; ${format}`), release]);
  return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: {
    'content-type': packet ? 'application/zip' : 'application/pdf',
    'content-disposition': `attachment; filename="notice-response-v${r.version}.${packet ? 'zip' : 'pdf'}"`,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  } });
}

/**
 * Close with a recorded outcome: "resolved" needs an evidence file on an agency
 * contact, transcript, receipt or accepted response, and no failed response
 * after the last accepted one; "exception" needs its documented reason.
 */
export async function closeNotice(db: D1Database, actor: Actor, noticeId: string, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer', 'preparer');
  const n = await visible(db, actor, noticeId); open(n);
  insist(actor.role !== 'preparer' || n.assignee_email === actor.email, 'Only the assigned practitioner, a reviewer or the principal closes a notice', 403);
  insist(body.outcome === 'resolved' || body.outcome === 'exception', 'Choose resolved or documented exception');
  const note = text(body.note, body.outcome === 'resolved' ? 'How it was resolved' : 'Why this is an exception', 4000);
  let evidence: string | null = null;
  const [canClose, done] = guard(db, `EXISTS(${responseScopeSql(actor)} AND n.status='open')`, ...responseScopeParams(actor, n.id));
  let checks: readonly D1PreparedStatement[] = [];
  if (body.outcome === 'resolved') {
    const submissionWhere = "notice_id=? AND kind='response_submitted' ORDER BY at DESC,rowid DESC LIMIT 1";
    const latestApproval = 'FROM b_notice_responses WHERE notice_id=? AND approved_at IS NOT NULL ORDER BY version DESC LIMIT 1';
    const submission = await stmt(db, `SELECT id,result,at FROM b_notice_events WHERE ${submissionWhere}`, n.id).first<Data>();
    const approved = await stmt(db, `SELECT id,approved_at ${latestApproval}`, n.id).first<Data>();
    insist(!approved || (submission && submission.at >= approved.approved_at), 'An approved response awaits separate evidence of submission', 409);
    insist(!submission || submission.result === 'accepted', 'The latest response is not accepted; the notice stays open until it is, or close it as a documented exception', 409);
    const e = await stmt(db, `SELECT e.id,e.kind,e.result,e.at FROM b_notice_events e WHERE e.id=? AND ${noticeEvidenceSql(actor)}`,
      text(body.evidenceEventId, 'Evidence'), n.id).first<Data>();
    insist(e && EVIDENCE.includes(e.kind) && (e.kind !== 'response_submitted' || e.result === 'accepted'),
      'Choose an entry with an evidence file: an agency contact, transcript, receipt or accepted response', 409);
    insist(!approved || (e.at >= approved.approved_at && ['receipt', 'response_submitted'].includes(e.kind)), 'Choose a receipt or accepted response with evidence for this submission', 409);
    evidence = e.id;
    checks = guard(db, `(SELECT id FROM b_notice_events WHERE ${submissionWhere}) IS ?
      AND (SELECT id ${latestApproval}) IS ? AND EXISTS(SELECT 1 FROM b_notice_events e WHERE e.id=? AND ${noticeEvidenceSql(actor)})`,
      n.id, submission?.id ?? null, n.id, approved?.id ?? null, e.id, n.id);
  }
  await atomic(db, actor, [
    canClose, ...checks.slice(0, 1),
    stmt(db, "UPDATE b_notices SET status='closed',outcome=?,outcome_note=?,evidence_event_id=?,closed_by=?,closed_at=? WHERE id=? AND status='open'", body.outcome, note, evidence, actor.email, now(), n.id),
    audit(db, actor, 'notice.closed', n.id, `${body.outcome}: ${note}`), ...checks.slice(1), done]);
  return noticeDetail(db, actor, n.id);
}
