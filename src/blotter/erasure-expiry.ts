import { agentCustodyHeld } from './agent-door/custody.ts';
import { hasOpenScopeAmendment, proposalExpiryGuard, signatureExpiryEffects } from './signatures-retention';
import { invoiceExpiryEffects } from './invoices-erasure';
import { invoiceOpenBalances,noInvoiceOpenBalanceSql } from './invoices-sources';
// ERASURE-002 Ready to erase (ct 22 Oct 2026). Nothing expires or is purged automatically:
// a retained record whose period (or later retain-until date) has passed is listed here and is
// erased only when the principal confirms it. Confirmation removes the record's bytes and
// personal fields and keeps the record, its kind, number, totals, revision, sign-off
// attribution and SHA-256. A held record is skipped and named.
import { createPortability } from '@runeditrun/rer/modules/portability';
import policy from './archive-policy.mjs';
import { firmToday, marksCovering } from './client-retention';
import { GUARDS } from './client-erasure';
import { lit } from './erasure-scope';
import { clocks, DEFAULT_YEARS, type Clocked } from './retention-clock';
import { atomic, audit, guard, human, id, insist, need, now, rows, stmt, text, type Actor, type Data } from './model';

type Effect = { table: string; label: string; where: string; set?: string; action: 'redact' | 'delete' };
const MARK = '[erased]';
const clearEfileOriginal = `original_base64=NULL,roster='[]',file_name='${MARK}',intent_sha256=NULL`;

/** What confirming one record removes: bytes and personal fields only; ids, kinds, totals, revisions, attribution and hashes stay. */
function effects(record: Clocked, at: string, today: string): Effect[] {
  if(record.kind==='signature')return signatureExpiryEffects(record.id,at);
  if(record.kind==='invoice')return invoiceExpiryEffects(record.id,at);
  const r = lit(record.id);
  if (record.kind === 'efile_auth') return [
    { table: 'b_efile_authorizations', label: 'Form 8879 original and spouse roster on the last retained copy', action: 'redact',
      where: `erased_at IS NULL AND id=(SELECT authorization_id FROM b_efile_signed_pdfs WHERE id=${r})
        AND NOT EXISTS(SELECT 1 FROM b_efile_pdf_retention WHERE authorization_id=b_efile_authorizations.id AND id<>${r})`,
      set: `${clearEfileOriginal},erased_at=${lit(at)}` },
    { table: 'b_efile_signed_pdfs', label: 'Returned Form 8879 PDF and spouse verification entries (digest and review attribution stay)', action: 'redact',
      where: `id=${r} AND erased_at IS NULL`, set: `signed_base64=NULL,file_name='${MARK}',verifications='[]',erased_at=${lit(at)}` },
  ];
  if (record.kind === 'job') return [
    { table: 'b_efile_authorizations', label: 'Unsigned 8879 originals and spouse roster', where: `job_id=${r} AND erased_at IS NULL
      AND id NOT IN (SELECT authorization_id FROM b_efile_pdf_retention)
      AND NOT EXISTS(SELECT 1 FROM b_retention_marks m WHERE m.released_at IS NULL AND (m.kind='hold' OR m.until>=${lit(today)}) AND (m.client_id IS NULL OR m.client_id=b_efile_authorizations.client_id) AND (m.scope='client' OR (m.scope='class' AND m.class='efile_auth') OR (m.scope='file' AND m.target_id=b_efile_authorizations.file_id)))`, set: `${clearEfileOriginal},erased_at=${lit(at)}`, action: 'redact' },
    { table: 'b_filing_status', label: 'Practitioner no-status declaration and replay intent (source references and attribution stay)', where: `job_id=${r} AND erased_at IS NULL`, set: `no_status_declaration=NULL,intent_sha256=NULL,erased_at=${lit(at)}`, action: 'redact' },
    { table: 'b_filing_rejections', label: 'Practitioner rejection declarations, codes and replay intent (source references and attribution stay)', where: `job_id=${r} AND erased_at IS NULL`, set: `no_status_declaration=NULL,reject_code=NULL,intent_sha256=NULL,erased_at=${lit(at)}`, action: 'redact' },
    { table: 'b_files', label: 'Accepted document bytes (name, size and SHA-256 stay)', where: `job_id=${r} AND erased_at IS NULL`, set: `content_base64=NULL,erased_at=${lit(at)},erased_by='retention expiry',erase_reason='retention period ended'`, action: 'redact' },
    { table: 'b_file_text', label: 'Extracted text', where: `file_id IN (SELECT id FROM b_files WHERE job_id=${r})`, action: 'delete' },
    { table: 'b_organizer_submissions', label: 'Consumed organizer originals', where: `organizer_id IN (SELECT id FROM b_job_organizers WHERE job_id=${r}) AND erased_at IS NULL`, set: `answers=NULL,review_note=NULL,erased_at=${lit(at)}`, action: 'redact' },
    { table: 'b_job_answers', label: 'Recorded answers', where: `job_id=${r} AND value IS NOT NULL`, set: 'value=NULL', action: 'redact' },
    { table: 'b_job_steps', label: 'Checklist attachment bytes', where: `job_id=${r} AND attachment_base64 IS NOT NULL`, set: 'attachment_base64=NULL', action: 'redact' },
    { table: 'b_deliverable_versions', label: 'Approved deliverable bytes', where: `job_id=${r} AND content_base64<>''`, set: `content_base64='',note='${MARK}'`, action: 'redact' },
    { table: 'b_document_annotations', label: 'Annotations', where: `file_id IN (SELECT id FROM b_files WHERE job_id=${r}) AND note<>'${MARK}'`, set: `note='${MARK}'`, action: 'redact' },
    { table: 'b_transaction_rounds', label: 'Transaction answers, reviewer notes and receipt bytes (attribution and hashes stay)', where: `question_id IN (SELECT id FROM b_transaction_questions WHERE job_id=${r} AND erased_at IS NULL)`, set: 'prompt=NULL,answer=NULL,decision_note=NULL,receipt_name=NULL,receipt_mime=NULL,receipt_base64=NULL', action: 'redact' },
    { table: 'b_transaction_questions', label: 'Statement line details and transaction drafts (source reference and amount stay)', where: `job_id=${r} AND erased_at IS NULL`, set: `line_ref=NULL,description=NULL,draft=NULL,decline_note=NULL,erased_at=${lit(at)}`, action: 'redact' },
    { table: 'b_readiness_questions', label: 'Readiness decision notes', where: `job_id=${r} AND (decision_note IS NOT NULL OR resolution IS NOT NULL)`, set: 'decision_note=NULL,resolution=NULL', action: 'redact' },
    { table: 'b_bank_reconciliations', label: 'Bank reconciliation amounts (evidence references and attribution stay)',
      where: `job_id=${r} AND erased_at IS NULL`, set: `statement_cents=NULL,ledger_cents=NULL,outstanding_checks_cents=NULL,deposits_in_transit_cents=NULL,erased_at=${lit(at)}`, action: 'redact' },
  ];
  if (record.kind === 'engagement') return [
    { table: 'b_engagements', label: 'Signed letter bytes and signer names (title, signed date and SHA-256 stay)', where: `id=${r} AND erased_at IS NULL`, set: `content_base64=NULL,title='${MARK}',signers='["${MARK}"]',erased_at=${lit(at)}`, action: 'redact' },
  ];
  const lines = `(SELECT substr(source_key,6) FROM b_export_sources WHERE export_id=${r} AND source_key LIKE 'time:%')`, spend = `(SELECT substr(source_key,5) FROM b_export_sources WHERE export_id=${r} AND source_key LIKE 'exp:%')`;
  return [
    { table: 'b_exports', label: 'Approved export CSV bytes and line snapshot (number, totals, revision and SHA-256 stay)', where: `id=${r} AND csv<>''`, set: `csv='',snapshot=json_object('erased',1,'totalCents',total_cents)`, action: 'redact' },
    { table: 'b_time', label: 'Snapshotted time descriptions', where: `id IN ${lines} AND description<>'${MARK}'`, set: `description='${MARK}'`, action: 'redact' },
    { table: 'b_expenses', label: 'Snapshotted expense descriptions and receipts', where: `id IN ${spend} AND description<>'${MARK}'`, set: `description='${MARK}',receipt_name=NULL,receipt_mime=NULL,receipt_size=NULL,receipt_base64=NULL`, action: 'redact' },
  ];
}

async function confirmed(db: D1Database) { return new Set((await rows(db, 'SELECT kind||\':\'||record_id k FROM b_expiry_erasures')).map(r => String(r.k))); }

/** Every retained record past its date that no hold preserves, with what confirming it removes. */
export async function readyToErase(db: D1Database, actor: Actor) {
  human(actor); need(actor, 'owner');
  const agentHold=!!await agentCustodyHeld(db);
  const today = await firmToday(db), done = await confirmed(db), ready: Data[] = [], skipped: Data[] = [];
  for (const c of await clocks(db)) {
    if (done.has(`${c.kind}:${c.id}`)) continue;
    const jobId = c.kind === 'job' ? c.id : c.kind === 'signature'
      ? (await stmt(db, 'SELECT job_id FROM b_signatures WHERE id=?', c.id).first<Data>())?.job_id : c.jobId;
    const target = { clientIds: c.clientIds, jobId, fileId: c.fileId, cls: c.cls,
      ...(c.kind === 'signature' ? { signatureId: c.id } : {}),
      ...(c.kind === 'engagement' ? { engagementId: c.id } : c.kind === 'job' || c.kind === 'efile_auth' ? {} : { exportId: c.id }) };
    const marks = await marksCovering(db, target), files = c.kind === 'job' ? await rows(db, 'SELECT id FROM b_files WHERE job_id=?', c.id) : [];
    const fileHolds = (await marksCovering(db, { ...target, fileId: undefined }, ['hold'])).length ? [] : (await rows(db, "SELECT id,target_id,reason,owner FROM b_retention_marks WHERE scope='file' AND kind='hold' AND released_at IS NULL")).filter(m => files.some(f => f.id === m.target_id));
    const until = marks.filter(m => m.kind === 'retain').map(m => String(m.until)).sort().at(-1) ?? null, effective = [c.expiry, until].filter(Boolean).sort().at(-1)!;
    const holds = [...marks.filter(m => m.kind === 'hold'), ...fileHolds];
    const row = { kind: c.kind, id: c.id, class: c.cls, clientIds: c.clientIds, client: (await rows(db, 'SELECT name FROM b_clients WHERE id=?', c.clientIds[0]))[0]?.name ?? null, label: c.label, clock: c.clock, years: c.years, expiry: c.expiry, retainedUntil: until, effective };
    if (effective >= today) continue;
    if(c.kind==='invoice' && (await invoiceOpenBalances(db,c.clientIds[0])).length){skipped.push({...row,heldBy:[{id:'open-balance',reason:'Open invoice balance or unapplied credit/deposit',owner:'Principal'}]});continue;}
    if(c.familyCompletedAt && await hasOpenScopeAmendment(db,c.id)){skipped.push({...row,heldBy:[{id:'open-scope-amendment',reason:'Complete or void the open scope amendment first',owner:'Principal'}]});continue;}
    if(agentHold){skipped.push({...row,heldBy:[{id:'agent-evidence-custody',reason:'Retained agent decision evidence requires atomic redaction',owner:'Principal'}]});continue;}
    if (holds.length) { skipped.push({ ...row, heldBy: holds.map(h => ({ id: h.id, reason: h.reason, owner: h.owner })) }); continue; }
    const counts = [];
    for (const e of effects(c, now(), today)) counts.push({ table: e.table, label: e.label, count: Number((await stmt(db, `SELECT count(*) n FROM ${e.table} WHERE ${e.where}`).first<Data>())?.n ?? 0) });
    ready.push({ ...row, effects: counts.filter(e => e.count > 0) });
  }
  return { today, ready, held: skipped };
}

/** The principal confirms one Ready to erase record. Bytes and personal fields go; the record stays. */
export async function confirmExpiry(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner');
  const reason = text(body.reason, 'Reason', 1000), list = await readyToErase(db, actor);
  const item = list.ready.find(r => r.kind === body.kind && r.id === body.id);
  const held = list.held.find(r => r.kind === body.kind && r.id === body.id);
  insist(held?.heldBy?.[0]?.id !== 'open-scope-amendment', 'Complete or void the open scope amendment before expiring this letter.', 409);
  insist(!held, `This record is preserved by hold ${String(held?.heldBy?.[0]?.id ?? '').slice(0, 8)} (${held?.heldBy?.[0]?.reason}). Release the hold first.`, 409);
  insist(item, 'This record is not past its retention date, was already erased, or is not retained', 409);
  const jobRevision = item.kind === 'job' ? await stmt(db, "SELECT revision FROM b_jobs WHERE id=? AND status='signed_off'", item.id).first<string>('revision') : null;
  const record = (await clocks(db)).find(c => c.kind === item.kind && c.id === item.id);
  insist(record && record.clock === item.clock && record.expiry === item.expiry && record.expiry < list.today, 'This record has changed. Refresh the retention preview.', 409);
  const at = now(), list2 = effects(record, at, list.today);
  const triggers = await rows(db, `SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN (${[...GUARDS, 'b_exports_transition','b_invoice_document_immutable'].map(() => '?').join(',')})`, ...GUARDS, 'b_exports_transition','b_invoice_document_immutable');
  const service = await createPortability({ db, policy }), expiryId = id();
  const [check, release] = guard(db, 'NOT EXISTS(SELECT 1 FROM b_expiry_erasures WHERE kind=? AND record_id=?)', item.kind, item.id);
  const efileGuard = record.kind === 'efile_auth' ? guard(db, `EXISTS(SELECT 1 FROM b_efile_pdf_retention p WHERE p.id=? AND p.clock=?
    AND coalesce((SELECT years FROM b_retention_periods WHERE class='efile_auth'),?)=?
    AND (NOT EXISTS(SELECT 1 FROM b_efile_pdf_retention other WHERE other.authorization_id=p.authorization_id AND other.id<>p.id))=?
    AND NOT EXISTS(SELECT 1 FROM b_retention_marks m WHERE m.released_at IS NULL AND (m.kind='hold' OR m.until>=?)
      AND (m.client_id IS NULL OR m.client_id=p.client_id)
      AND (m.scope='client' OR (m.scope='class' AND m.class='efile_auth') OR (m.scope='job' AND m.target_id=p.job_id) OR (m.scope='file' AND m.target_id=p.file_id))))`,
    record.id, record.clock, DEFAULT_YEARS, record.years, Number(item.effects.some((e: Data) => e.table === 'b_efile_authorizations')), list.today) : [];
  const liveRecord = record.kind === 'job' ? guard(db, "EXISTS(SELECT 1 FROM b_jobs WHERE id=? AND status='signed_off' AND revision=?)", record.id, jobRevision)
    : record.kind === 'invoice' ? guard(db, noInvoiceOpenBalanceSql, record.clientIds[0], record.clientIds[0]) : [];
  const batch: D1PreparedStatement[] = [check, ...liveRecord,
    ...(record.familyCompletedAt ? proposalExpiryGuard(db, record.id, record.familyCompletedAt) : []),
    ...triggers.map(t => stmt(db, `DROP TRIGGER ${t.name}`)),
    stmt(db, 'INSERT INTO b_expiry_erasures(id,kind,record_id,client_id,reason,confirmed_by,confirmed_at,counts,journal_epoch) VALUES(?,?,?,?,?,?,?,?,0)', expiryId, item.kind, item.id, item.clientIds[0] ?? null, reason, actor.email, at, JSON.stringify(item.effects))];
  batch.push(...efileGuard);
  for (const e of list2) batch.push(stmt(db, e.action === 'delete' ? `DELETE FROM ${e.table} WHERE ${e.where}` : `UPDATE ${e.table} SET ${e.set} WHERE ${e.where}`));
  batch.push(...triggers.map(t => stmt(db, String(t.sql))), ...await service.redactionStatements(), ...await service.invalidateTransfersStatements(), audit(db, actor, 'retention.expired', item.id, `${item.kind}; ${item.class}; ${reason}`), release);
  await atomic(db, actor, batch);
  const epoch = Number((await stmt(db, 'SELECT epoch FROM rer_portability_state WHERE id=1').first<Data>())?.epoch ?? 0);
  await stmt(db, 'UPDATE b_expiry_erasures SET journal_epoch=? WHERE id=?', epoch, expiryId).run();
  return { id: expiryId, kind: item.kind, recordId: item.id, class: item.class, effects: item.effects, journalEpoch: epoch };
}
