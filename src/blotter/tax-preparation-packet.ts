import { strToU8, zipSync } from 'fflate';
import { attachmentResponse, staffDownloadAudit } from './document-downloads';
import { documentBytes, PACKET_LIMITS } from './document-packets';
import { staffFile } from './document-source';
import { seal, unseal } from './mfa';
import { atomic, audit, digest, guard, human, insist, job, need, rows, stmt, text, visibleJobParams, visibleJobSql, type Actor, type Data } from './model';
import { documentAuthority, freshAccess } from './permissions';

const FORMAT = 'blotter.tax-preparation-packet/1';
const MAX_FILES = 20;
const PREVIEW_MS = 15 * 60_000;
const STALE = 'The tax packet preview changed or expired. Preview the selection again.';

type ReturnContext = {
  jobId: string; clientId: string; clientName: string; entityType: string; clientRevision: string;
  periodStart: string; periodEnd: string; form: string; jurisdiction: string; ruleKey: string;
};
export type TaxPacketSource = {
  fileId: string; name: string; size: number; sha256: string; packetId: string; version: number; requestLabel: string;
};
type ApprovedSource = TaxPacketSource & { acceptedAt: string; acceptedBy: string; reviewRevision: string | null };
type PreviewProof = { sessionId: string; jobId: string; fileIds: string[]; fingerprint: string; expiresAt: number };

const returnSql = `SELECT b_jobs.id jobId,c.id clientId,c.name clientName,c.entity_type entityType,c.revision clientRevision,
  b_jobs.period_start periodStart,d.period_end periodEnd,d.rule_key ruleKey,
  json_extract(r.definition,'$.form') form,json_extract(r.definition,'$.jurisdiction') jurisdiction
  FROM b_jobs JOIN b_clients c ON c.id=b_jobs.client_id JOIN b_job_deadlines d ON d.job_id=b_jobs.id
  JOIN b_deadline_rules r ON r.key=d.rule_key
  WHERE b_jobs.id=? AND ${visibleJobSql} AND c.erased_at IS NULL AND c.merged_into IS NULL AND r.kind='agency'`;

async function returnContext(db: D1Database, actor: Actor, jobId: string) {
  human(actor); need(actor, 'owner', 'reviewer', 'preparer');
  insist(actor.channel === 'person' && actor.sessionId && !actor.readOnly, 'A writable staff session is required', 403);
  const j = await job(db, actor, jobId);
  const context = await stmt(db, returnSql, j.id, ...visibleJobParams(actor)).first<ReturnContext>();
  insist(context, 'This job has no available agency return obligation', 404);
  return context;
}

const sourceSql = (actor: Actor) => `SELECT f.file_key fileId,f.name,f.size,f.sha256,
  COALESCE(p.packet_id,f.file_key) packetId,COALESCE(p.version,1) version,
  r.label requestLabel,r.updated_at acceptedAt,r.updated_by acceptedBy,p.revision reviewRevision
  FROM b_document_sources f JOIN b_files b ON b.id=f.file_key
  JOIN b_requests r ON r.id=b.request_id AND r.job_id=f.job_id
  LEFT JOIN b_document_packets p ON p.file_id=f.file_key
  WHERE f.job_id=? AND f.client_id=? AND f.kind='file' AND f.mime='application/pdf' AND f.content_base64 IS NOT NULL
  AND r.status='accepted' AND COALESCE(p.review_status,'unreviewed') IN ('unreviewed','accepted')
  AND NOT EXISTS(SELECT 1 FROM b_document_packets n WHERE n.previous_file_id=f.file_key)
  AND ${documentAuthority(actor, 'f.file_key')}`;

export async function taxPacketSources(db: D1Database, actor: Actor, jobId: string) {
  const { clientId } = await returnContext(db, actor, jobId);
  const sources = await rows(db, `${sourceSql(actor)} ORDER BY r.ordinal,f.name,f.file_key`, jobId, clientId);
  return { sources: sources.map(({ fileId, name, size, requestLabel, version }) => ({ fileId, name, size, requestLabel, version })) };
}

function archivePath(name: string, index: number) {
  const safe = name.replace(/\.pdf$/i, '').replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/^[. ]+|[. ]+$/g, '');
  return `sources/${String(index + 1).padStart(2, '0')}-${safe || 'source'}.pdf`;
}

async function prepare(db: D1Database, actor: Actor, context: ReturnContext, fileIds: string[], stale: boolean) {
  const { jobId, clientId, clientName, entityType, periodStart, periodEnd, form, jurisdiction } = context;
  // One JSON parameter keeps the selection bounded within D1's bind limit.
  const matching = await stmt(db, `${sourceSql(actor)} AND f.file_key IN (SELECT value FROM json_each(?))`, jobId, clientId, JSON.stringify(fileIds)).all<ApprovedSource>();
  const byId = new Map(matching.results.map(file => [file.fileId, file]));
  const files = fileIds.map(fileId => {
    const file = byId.get(fileId);
    insist(file, stale ? STALE : 'Choose eligible PDFs from accepted requests on this job', stale ? 409 : 404);
    return file;
  });
  insist(files.reduce((size, file) => size + file.size, 0) <= PACKET_LIMITS.maxBytes, 'Select up to 20 MiB of PDFs per tax packet', 413);
  const manifest = {
    format: FORMAT, purpose: 'manual tax preparation handoff',
    return: { jobId, clientId, clientName, entityType, form, jurisdiction, periodStart, periodEnd, taxYear: Number(periodEnd.slice(0, 4)) },
    files: files.map(({ fileId, name, size, sha256, packetId, version, requestLabel }, index) =>
      ({ fileId, name, size, sha256, packetId, version, requestLabel, path: archivePath(name, index) })),
  };
  const reviews = files.map(file => [file.acceptedAt, file.acceptedBy, file.reviewRevision]);
  const fingerprint = await digest(JSON.stringify([manifest, context.clientRevision, context.ruleKey, actor.accessRevision, reviews]));
  return { manifest, fingerprint, files };
}

export async function previewTaxPacket(db: D1Database, actor: Actor, jobId: string, secret: string, body: Data) {
  const context = await returnContext(db, actor, jobId);
  insist(Array.isArray(body.fileIds) && body.fileIds.length >= 1 && body.fileIds.length <= MAX_FILES, `Select 1 to ${MAX_FILES} source PDFs`);
  const fileIds = body.fileIds.map((fileId: unknown) => text(fileId, 'Source PDF', 100));
  insist(new Set(fileIds).size === fileIds.length, 'Choose each source PDF only once');
  const { manifest, fingerprint } = await prepare(db, actor, context, fileIds, false);
  const proof: PreviewProof = { sessionId: actor.sessionId!, jobId, fileIds, fingerprint, expiresAt: Date.now() + PREVIEW_MS };
  return { manifest, preview: await seal(secret + FORMAT, JSON.stringify(proof)) };
}

export async function downloadTaxPacket(db: D1Database, actor: Actor, jobId: string, secret: string, body: Data) {
  const context = await returnContext(db, actor, jobId);
  insist(body.approved === true, 'Approve the previewed tax preparation packet before downloading');
  const token = text(body.preview, 'Packet preview', 4096);
  let proof: PreviewProof | undefined;
  try { proof = JSON.parse(await unseal(secret + FORMAT, token)); } catch { /* Invalid and expired previews use the same refusal. */ }
  insist(proof && proof.jobId === jobId && proof.sessionId === actor.sessionId && proof.expiresAt > Date.now(), STALE, 409);
  await freshAccess(db, actor);
  const { manifest, fingerprint, files } = await prepare(db, actor, context, proof.fileIds, true);
  insist(fingerprint === proof.fingerprint, STALE, 409);

  const manifestBytes = strToU8(JSON.stringify(manifest, null, 2) + '\n');
  const entries: Record<string, Uint8Array> = { 'manifest.json': manifestBytes };
  for (const item of manifest.files) {
    const file = await staffFile(db, actor, item.fileId);
    insist(file.job_id === jobId && file.client_id === context.clientId && file.sha256 === item.sha256, STALE, 409);
    const bytes = await documentBytes(db, file);
    insist(bytes.length === item.size && await digest(bytes) === item.sha256, 'A stored PDF no longer matches its recorded hash', 409);
    insist(new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-', 'A selected file does not contain a PDF', 409);
    entries[item.path] = bytes;
  }
  // zipSync allocates its output in a new ArrayBuffer.
  const archive = zipSync(entries, { level: 0 }) as Uint8Array<ArrayBuffer>;

  // Commit download attribution only while the return, approval, files and session are still current.
  const manifestSha256 = await digest(manifestBytes);
  const at = Date.now();
  const [current, done] = guard(db, `EXISTS(SELECT 1 FROM (${returnSql}) t WHERE t.clientId=? AND t.clientRevision=?
    AND t.periodStart=? AND t.periodEnd=? AND t.ruleKey=? AND t.form=? AND t.jurisdiction=?)
    AND EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
      JOIN b_access_stepups a ON a.session_id=s.id AND a.email=o.email
      WHERE s.id=? AND s.operator_id=? AND s.revoked_at IS NULL AND s.expires_at>? AND s.operator_version=o.version AND a.verified_at>?)
    AND ? > ?`, jobId, ...visibleJobParams(actor), context.clientId, context.clientRevision,
    context.periodStart, context.periodEnd, context.ruleKey, context.form, context.jurisdiction,
    actor.sessionId, actor.id, at, new Date(at - 5 * 60_000).toISOString(), proof.expiresAt, at);
  const checks = files.map(file => guard(db, `EXISTS(SELECT 1 FROM (${sourceSql(actor)}) f WHERE f.fileId=?
    AND f.version=? AND f.sha256=? AND f.acceptedAt=? AND f.acceptedBy=? AND f.reviewRevision IS ?)`,
    jobId, context.clientId, file.fileId, file.version, file.sha256, file.acceptedAt, file.acceptedBy, file.reviewRevision));
  await atomic(db, actor, [current, ...checks.map(([check]) => check),
    audit(db, actor, 'deadline.tax_packet_downloaded', jobId, JSON.stringify({ fileCount: files.length, manifestSha256 })),
    ...files.map(file => staffDownloadAudit(db, actor, file.fileId, file.sha256, 'tax-packet')),
    ...checks.map(([, release]) => release), done]);
  return attachmentResponse(archive, `tax-preparation-${manifest.return.taxYear}-${jobId}.zip`, 'application/zip');
}
