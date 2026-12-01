// Practitioner-recorded Form 8879 intake and handwritten signature evidence.
import { documentBytes } from './document-packets';
import { decodeFile } from './documents';
import { openPdf, base64, unbase64 } from './signatures-pdf';
import { documentAuthority, requireDocument } from './permissions';
import { atomic, audit, digest, Fault, guard, id, insist, integer, job, need, now, rows, stmt, visibleJobParams, visibleJobSql, type Actor, type Data } from './model';

export const EFILE_BLOCKED = 'Required e-file signatures and independent review must be recorded on the current Form 8879 before moving to Ready to file.';
export const canEnterEfileReady = (db: D1Database, jobId: string) =>
  stmt(db, 'SELECT 1 FROM b_efile_ready WHERE job_id=?', jobId).first();

async function context(db: D1Database, actor: Actor, jobId: string, retained = false) {
  need(actor, 'owner', 'reviewer', 'preparer');
  insist(actor.channel === 'person' && !actor.automation && actor.sessionId, 'A native staff session is required', 403);
  const j = await job(db, actor, jobId);
  insist(await stmt(db, `SELECT 1 FROM b_clients c WHERE c.id=? AND c.merged_into IS NULL
    AND (c.erased_at IS NULL OR (?=1 AND EXISTS(SELECT 1 FROM b_efile_pdf_retention p WHERE p.job_id=? AND p.client_id=c.id)))`,
    j.client_id, Number(retained && actor.role === 'owner'), j.id).first(), 'Client unavailable', 404);
  const d = await stmt(db, `SELECT d.period_end FROM b_job_deadlines d JOIN b_deadline_rules r ON r.key=d.rule_key
    WHERE d.job_id=? AND json_extract(r.definition,'$.form')='1040' AND json_extract(r.definition,'$.jurisdiction')='US'`, jobId).first<Data>();
  return { j, taxYear: d ? Number(d.period_end.slice(0, 4)) : null };
}
const savedFor = (db: D1Database, jobId: string) => stmt(db, 'SELECT * FROM b_efile_authorizations WHERE job_id=?', jobId).first<Data>();
const pdfVersions = `SELECT id,version,file_name,sha256,attached_at,attached_by,verifications,reviewed_by,reviewed_at,erased_at
  FROM b_efile_signed_pdfs WHERE authorization_id=? ORDER BY version DESC`;
const latestPdf = (db: D1Database, authorizationId: string) => stmt(db, pdfVersions + ' LIMIT 1', authorizationId).first<Data>();
const pdfSummary = (pdf: Data) => ({ id: pdf.id, version: pdf.version, fileName: pdf.file_name, sha256: pdf.sha256,
  attachedBy: pdf.attached_by, attachedAt: pdf.attached_at, reviewedBy: pdf.reviewed_by, reviewedAt: pdf.reviewed_at });
// Same current-session and completed-factor boundary as native time writes.
export function efileSessionGuard(db: D1Database, actor: Actor) {
  return guard(db, `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
    WHERE s.id=? AND s.operator_id=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.operator_version=o.version)
    AND (EXISTS(SELECT 1 FROM b_enterprise_sessions s JOIN b_enterprise_connection c ON c.id=1 AND c.active=1 AND c.revision=s.revision
      JOIN b_enterprise_identities i ON i.id=s.identity_id AND i.active=1 AND i.blocked=0 WHERE s.session_id=? AND i.email=? AND s.mfa=1)
    OR ((NOT EXISTS(SELECT 1 FROM b_mfa_policy WHERE required=1) AND NOT EXISTS(SELECT 1 FROM b_mfa_factors WHERE email=? AND confirmed_at IS NOT NULL))
      OR (EXISTS(SELECT 1 FROM b_mfa_factors WHERE email=? AND confirmed_at IS NOT NULL) AND EXISTS(SELECT 1 FROM b_mfa_sessions WHERE session_id=? AND email=?))))`,
    actor.sessionId, actor.id, Date.now(), actor.sessionId, actor.email, actor.email, actor.email, actor.sessionId, actor.email);
}
function liveGuard(db: D1Database, actor: Actor, j: Data, file: Data, roster: Data[], taxYear: number) {
  return guard(db, `EXISTS(SELECT 1 FROM b_jobs JOIN b_clients c ON c.id=b_jobs.client_id
      WHERE b_jobs.id=? AND b_jobs.revision=? AND ${visibleJobSql} AND c.id=? AND c.erased_at IS NULL AND c.merged_into IS NULL AND c.lifecycle='active')
    AND EXISTS(SELECT 1 FROM b_job_deadlines d JOIN b_deadline_rules r ON r.key=d.rule_key WHERE d.job_id=?
      AND substr(d.period_end,1,4)=? AND json_extract(r.definition,'$.form')='1040' AND json_extract(r.definition,'$.jurisdiction')='US')
    AND EXISTS(SELECT 1 FROM b_files WHERE id=? AND job_id=? AND sha256=? AND erased_at IS NULL AND content_base64 IS NOT NULL)
    AND ${documentAuthority(actor, '?')}
    AND NOT EXISTS(SELECT 1 FROM json_each(?) s WHERE NOT EXISTS(SELECT 1 FROM b_client_contacts c
      WHERE c.id=json_extract(s.value,'$.contactId') AND c.revision=json_extract(s.value,'$.revision')
      AND c.client_id=? AND c.active=1 AND c.authorized=1 AND c.signer=1))`,
    j.id, j.revision, ...visibleJobParams(actor), j.client_id, j.id, String(taxYear), file.id, j.id, file.sha256, file.id, file.id, JSON.stringify(roster), j.client_id);
}
async function sourceFile(db: D1Database, actor: Actor, jobId: string, fileId: string) {
  await requireDocument(db, actor, fileId);
  const f = await stmt(db, 'SELECT * FROM b_files WHERE id=? AND job_id=? AND erased_at IS NULL AND content_base64 IS NOT NULL', fileId, jobId).first<Data>();
  insist(f, 'Original file unavailable on this engagement', 404);
  return f;
}
export async function efileAuthorization(db: D1Database, actor: Actor, jobId: string) {
  const { j, taxYear } = await context(db, actor, jobId, true), saved = await savedFor(db, jobId);
  insist(!saved || saved.client_id === j.client_id, 'Authorization unavailable for this client', 404);
  if (saved) await requireDocument(db, actor, saved.file_id);
  const [signed, ...earlier] = saved && !saved.erased_at ? await rows(db, pdfVersions, saved.id) : [];
  const verifications: Data[] = signed && !signed.erased_at ? JSON.parse(signed.verifications) : [];
  const signers: Data[] = saved && !saved.erased_at ? JSON.parse(saved.roster) : [];
  for (const signer of signers) {
    signer.currentAuthority = !!await stmt(db, 'SELECT 1 FROM b_client_contacts WHERE id=? AND client_id=? AND revision=? AND active=1 AND authorized=1 AND signer=1', signer.contactId, j.client_id, signer.revision).first();
    signer.verification = verifications.find(v => v.contactId === signer.contactId) ?? null;
    signer.signature = signer.verification ? 'verified_handwritten' : signed && !signed.erased_at ? 'awaiting_verification' : 'unavailable';
    signer.kba = 'unavailable';
  }
  const readyToFile = !!await canEnterEfileReady(db, jobId);
  const allVerified = signed && !signed.erased_at && !!await stmt(db, 'SELECT 1 FROM b_efile_current_signatures WHERE job_id=? AND id=?', jobId, signed.id).first();
  const canReview = j.status === 'review' && !j.reviewed_at && !!allVerified && !actor.readOnly
    && (actor.role === 'owner' || actor.email === j.reviewer_email) && ![j.preparer_email, j.submitted_by].includes(actor.email);
  return { eligible: taxYear !== null, jobId, clientId: j.client_id, taxYear, form: '8879', filingStatus: 'married_filing_jointly',
    source: 'practitioner-recorded; tax-software provenance and identity not verified', readyToFile, canReview,
    canCollect: !!saved && !saved.erased_at && !saved.restored && j.status === 'open' && !actor.readOnly && actor.email === j.reviewer_email
      && signers.every(s => s.currentAuthority),
    reasons: readyToFile ? [] : [
      ...(allVerified ? ['Both handwritten signatures verified. Independent review is required before moving to Ready to file.'] : [EFILE_BLOCKED]),
      ...(saved?.restored ? ['Restored historical evidence is inactive.'] : []),
      ...(signers.some(s => !s.currentAuthority) ? ['A reviewed contact changed or lost signer authority.'] : []),
    ],
    record: saved && !saved.erased_at ? { id: saved.id, fileId: saved.file_id, fileName: saved.file_name, sha256: saved.file_sha256,
      recordedBy: saved.recorded_by, recordedAt: saved.recorded_at, restored: !!saved.restored, signers,
      canDownloadSigned: !saved.restored || actor.role === 'owner',
      signed: signed && !signed.erased_at ? pdfSummary(signed) : null,
      earlierSigned: earlier.filter(pdf => !pdf.erased_at).map(pdfSummary) } : null,
    contacts: !saved && taxYear !== null ? await rows(db, 'SELECT id,name,revision FROM b_client_contacts WHERE client_id=? AND active=1 AND authorized=1 AND signer=1 ORDER BY name,id', j.client_id) : [] };
}
export async function recordEfileAuthorization(db: D1Database, actor: Actor, jobId: string, body: Data) {
  insist(!actor.readOnly, 'Writable staff access required', 403);
  insist(Object.keys(body).every(k => ['jobId','clientId','taxYear','form','filingStatus','fileId','spouseContactIds','spouseContactRevisions','reviewedFinalUnsigned','reviewedRequiredSigners'].includes(k)), 'Only unsigned intake fields are supported');
  const { j, taxYear } = await context(db, actor, jobId);
  insist(j.status === 'open' && taxYear !== null, 'Choose an open US 1040 client-year engagement', 409);
  insist(body.jobId === jobId && body.clientId === j.client_id && integer(body.taxYear, 'Tax year', 1900, 9999) === taxYear
    && body.form === '8879' && body.filingStatus === 'married_filing_jointly', 'Identify this exact client-year 1040 engagement and Form 8879', 409);
  insist(body.reviewedFinalUnsigned === true && body.reviewedRequiredSigners === true, 'Explicitly review the final unsigned form and both required spouses');
  insist(Array.isArray(body.spouseContactIds) && body.spouseContactIds.length === 2 && new Set(body.spouseContactIds).size === 2, 'Review two distinct required spouse contacts');
  insist(Array.isArray(body.spouseContactRevisions) && body.spouseContactRevisions.length === 2, 'Supply both reviewed contact revisions in spouse order');
  const roster: Data[] = [];
  for (const contactId of body.spouseContactIds) {
    const c = await stmt(db, 'SELECT id,name,revision FROM b_client_contacts WHERE id=? AND client_id=? AND active=1 AND authorized=1 AND signer=1', contactId, j.client_id).first<Data>();
    insist(c, 'Every required spouse must be a current authorized signer for this client', 409);
    insist(c.revision === body.spouseContactRevisions[roster.length], 'A required spouse contact changed. Review the current roster again.', 409);
    roster.push({ contactId: c.id, name: c.name, revision: c.revision, requirement: 'required spouse; practitioner-recorded' });
  }
  const file = await sourceFile(db, actor, j.id, String(body.fileId)), bytes = await documentBytes(db, file);
  insist(file.mime === 'application/pdf', 'Choose a PDF'); await openPdf(bytes);
  insist(await digest(bytes) === file.sha256, 'Original digest mismatch', 409);
  const intent = await digest(JSON.stringify([jobId, j.client_id, taxYear, file.id, file.sha256, roster]));
  const replay = async (saved: Data) => {
    insist(!saved.restored && !saved.erased_at && saved.intent_sha256 === intent, 'This engagement already has different or inactive unsigned intake', 409);
    const [live, done] = liveGuard(db, actor, j, file, roster, taxYear!), [session, sessionDone] = efileSessionGuard(db, actor);
    await atomic(db, actor, [session, live, done, sessionDone]);
    return efileAuthorization(db, actor, jobId);
  };
  const saved = await savedFor(db, jobId); if (saved) return replay(saved);
  const recordId = id(), at = now(), [live, done] = liveGuard(db, actor, j, file, roster, taxYear), [session, sessionDone] = efileSessionGuard(db, actor);
  try {
    await atomic(db, actor, [session, live,
      stmt(db, `INSERT INTO b_efile_authorizations(id,job_id,client_id,tax_year,form,filing_status,file_id,file_name,file_sha256,original_base64,roster,intent_sha256,recorded_by,recorded_at)
        VALUES(?,?,?,?,'8879','married_filing_jointly',?,?,?,?,?,?,?,?)`, recordId, jobId, j.client_id, taxYear, file.id, file.name, file.sha256, base64(bytes), JSON.stringify(roster), intent, actor.email, at),
      audit(db, actor, 'efile.unsigned_recorded', jobId, `Form 8879; tax year ${taxYear}; practitioner-recorded original ${file.sha256}; two reviewed required spouses; no signing or filing evidence`), done, sessionDone]);
  } catch (error) {
    if (error instanceof Fault && error.status === 409) { const winner = await savedFor(db, jobId); if (winner) return replay(winner); }
    throw error;
  }
  return efileAuthorization(db, actor, jobId);
}
export async function downloadEfileOriginal(db: D1Database, actor: Actor, jobId: string) {
  const { j, taxYear } = await context(db, actor, jobId), saved = await savedFor(db, jobId);
  insist(taxYear !== null && saved && !saved.erased_at && saved.original_base64 && taxYear === saved.tax_year && j.client_id === saved.client_id, 'Original unavailable', 404);
  insist(!saved.restored, 'Restored intake is inactive', 409);
  const file = await sourceFile(db, actor, jobId, saved.file_id), roster = JSON.parse(saved.roster);
  const [live, done] = liveGuard(db, actor, j, file, roster, taxYear), [session, sessionDone] = efileSessionGuard(db, actor);
  const [original, originalDone] = guard(db, 'EXISTS(SELECT 1 FROM b_efile_authorizations WHERE id=? AND erased_at IS NULL AND restored=0 AND file_sha256=? AND original_base64 IS NOT NULL)', saved.id, saved.file_sha256);
  await atomic(db, actor, [session, live, original, audit(db, actor, 'efile.original_downloaded', jobId, `Practitioner-recorded unsigned original ${saved.file_sha256}`), originalDone, done, sessionDone]);
  return pdfDownload(saved.original_base64, saved.file_name);
}

function pdfDownload(encoded: string, name: string) {
  return new Response(unbase64(encoded), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name.replace(/[^A-Za-z0-9._ -]/g, '_')}"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
}

async function collection(db: D1Database, actor: Actor, jobId: string) {
  const { j, taxYear } = await context(db, actor, jobId);
  need(actor, 'owner', 'reviewer');
  insist(!actor.readOnly && actor.email === j.reviewer_email, 'Only the assigned reviewer can record handwritten signature evidence', 403);
  insist(j.status === 'open', 'Return the job to open work before changing signature evidence', 409);
  const saved = await savedFor(db, jobId);
  insist(saved && !saved.restored && !saved.erased_at && saved.original_base64 && taxYear !== null && taxYear === saved.tax_year && j.client_id === saved.client_id,
    'Record live unsigned intake for this client and tax year first', 409);
  const file = await sourceFile(db, actor, jobId, saved.file_id), roster: Data[] = JSON.parse(saved.roster);
  const [live, liveDone] = liveGuard(db, actor, j, file, roster, taxYear), [session, sessionDone] = efileSessionGuard(db, actor);
  const latest = await latestPdf(db, saved.id);
  const [current, currentDone] = guard(db, `EXISTS(SELECT 1 FROM b_efile_authorizations WHERE id=? AND restored=0 AND erased_at IS NULL AND original_base64 IS NOT NULL)
    AND (SELECT max(version) FROM b_efile_signed_pdfs WHERE authorization_id=?) IS ?`, saved.id, saved.id, latest?.version ?? null);
  return { j, saved, roster, latest, before: [session, live, current], after: [currentDone, liveDone, sessionDone] };
}

export async function attachEfileSigned(db: D1Database, actor: Actor, jobId: string, body: Data) {
  const { j, saved, latest, before, after } = await collection(db, actor, jobId);
  insist(body.matchesOriginal === true, 'Confirm this returned Form 8879 matches the original for this client and tax year');
  const file = decodeFile(body.file ?? {});
  insist(file.mime === 'application/pdf', 'Choose a PDF');
  await openPdf(file.bytes);
  const sha256 = await digest(file.bytes);
  insist(sha256 !== saved.file_sha256, 'Choose the returned signed PDF', 409);
  if (latest && !latest.erased_at && latest.sha256 === sha256) {
    await atomic(db, actor, [...before, ...after]);
    return efileAuthorization(db, actor, jobId);
  }
  insist((body.previousId ?? null) === (latest?.id ?? null), 'The attached PDF changed. Refresh before replacing it.', 409);
  insist(!await stmt(db, 'SELECT 1 FROM b_sub_statuses WHERE id=? AND efile_ready=1', j.sub_status_id).first(),
    'Move the job out of Ready to file before replacing its signed PDF', 409);
  await atomic(db, actor, [...before,
    stmt(db, `INSERT INTO b_efile_signed_pdfs(id,authorization_id,version,file_name,sha256,signed_base64,attached_by,attached_at)
      VALUES(?,?,?,?,?,?,?,?)`, id(), saved.id, (latest?.version ?? 0) + 1, file.name, sha256, file.encoded, actor.email, now()),
    audit(db, actor, 'efile.signed_attached', jobId, `Handwritten Form 8879 PDF ${sha256}; reviewed against original ${saved.file_sha256}`), ...after]);
  return efileAuthorization(db, actor, jobId);
}

export async function verifyEfileSpouse(db: D1Database, actor: Actor, jobId: string, body: Data) {
  const { latest, roster, before, after } = await collection(db, actor, jobId);
  insist(latest && !latest.erased_at && body.signedId === latest.id, 'Review the current returned PDF before verifying a spouse', 409);
  insist(body.confirmed === true, 'Confirm that this spouse’s handwritten signature is present on this PDF');
  const signer = roster.find(s => s.contactId === body.contactId);
  insist(signer, 'Choose a required spouse on this authorization', 409);
  const verifications: Data[] = JSON.parse(latest.verifications);
  const [same, sameDone] = guard(db, 'EXISTS(SELECT 1 FROM b_efile_signed_pdfs WHERE id=? AND erased_at IS NULL AND verifications=?)', latest.id, latest.verifications);
  const exists = verifications.some(v => v.contactId === signer.contactId);
  if (!exists) verifications.push({ contactId: signer.contactId, by: actor.email, at: now() });
  await atomic(db, actor, [...before, same, ...(exists ? [] : [
    stmt(db, 'UPDATE b_efile_signed_pdfs SET verifications=? WHERE id=?', JSON.stringify(verifications), latest.id),
    audit(db, actor, 'efile.spouse_verified', jobId, `Required spouse ${roster.indexOf(signer) + 1} on handwritten Form 8879 ${latest.sha256}`),
    ...(verifications.length === roster.length ? [audit(db, actor, 'efile.signatures_verified', jobId,
      JSON.stringify({ signedId: latest.id, sha256: latest.sha256, summary: 'Both required spouses verified' }))] : []),
  ]), sameDone, ...after]);
  return efileAuthorization(db, actor, jobId);
}

export async function downloadEfileSigned(db: D1Database, actor: Actor, jobId: string, signedId: string) {
  const { j } = await context(db, actor, jobId, true);
  const saved = await savedFor(db, jobId);
  insist(saved && !saved.erased_at && saved.client_id === j.client_id, 'Signed PDF unavailable', 404);
  insist(!saved.restored || actor.role === 'owner', 'Only the principal can download restored signature evidence', 403);
  await requireDocument(db, actor, saved.file_id);
  const pdf = await stmt(db, 'SELECT file_name,sha256,signed_base64 FROM b_efile_signed_pdfs WHERE id=? AND authorization_id=? AND erased_at IS NULL', signedId, saved.id).first<Data>();
  insist(pdf, 'Signed PDF unavailable', 404);
  const [session, sessionDone] = efileSessionGuard(db, actor);
  const [live, done] = guard(db, `EXISTS(SELECT 1 FROM b_efile_signed_pdfs p JOIN b_efile_authorizations a ON a.id=p.authorization_id
    JOIN b_jobs ON b_jobs.id=a.job_id JOIN b_clients c ON c.id=a.client_id AND c.id=b_jobs.client_id
    WHERE p.id=? AND a.job_id=? AND p.erased_at IS NULL AND a.erased_at IS NULL
    AND (a.restored=0 AND c.erased_at IS NULL OR ?='owner') AND c.merged_into IS NULL
    AND ${visibleJobSql} AND ${documentAuthority(actor, 'a.file_id')})`, signedId, jobId, actor.role, ...visibleJobParams(actor));
  await atomic(db, actor, [session, live, audit(db, actor, 'efile.signed_downloaded', jobId, `Handwritten Form 8879 PDF ${pdf.sha256}`), done, sessionDone]);
  return pdfDownload(pdf.signed_base64, pdf.file_name);
}

export async function efileReviewStatements(db: D1Database, actor: Actor, j: Data, signedId: unknown, note: string) {
  insist(actor.channel === 'person' && !actor.automation && actor.sessionId && !actor.readOnly, 'A writable staff session is required', 403);
  insist(!j.reviewed_at, 'Record filing review before partner sign-off', 409);
  insist(actor.email !== j.preparer_email && actor.email !== j.submitted_by, 'A different person must review this job', 403);
  insist(typeof signedId === 'string' && signedId.length > 0, 'Choose the returned PDF for review');
  const saved = await savedFor(db, j.id);
  insist(saved && await stmt(db, 'SELECT 1 FROM b_efile_current_signatures WHERE job_id=? AND id=?', j.id, signedId).first(),
    'Verify both required handwritten signatures on the current PDF before recording filing review', 409);
  await requireDocument(db, actor, saved.file_id);
  const [session, sessionDone] = efileSessionGuard(db, actor);
  const [current, done] = guard(db, `EXISTS(SELECT 1 FROM b_efile_current_signatures WHERE job_id=? AND id=?)
    AND ${documentAuthority(actor, '?')}`, j.id, signedId, saved.file_id, saved.file_id);
  return [session, current,
    stmt(db, 'UPDATE b_efile_signed_pdfs SET reviewed_submission=?,reviewed_by=?,reviewed_at=? WHERE id=?', j.submitted_at, actor.email, now(), signedId),
    audit(db, actor, 'efile.independently_reviewed', j.id, note), done, sessionDone];
}
