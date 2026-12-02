// Move-in kit on Base import-kit: dry run, reviewed commit, journal, resume and undo.
// Adapted from just-every/run-satchel src/satchel/imports.ts (MIT).
import { applyD1ImportBatches, canonicalJson, createD1ImportJob, planD1Import, readD1ImportJob, readD1ImportOriginals, readD1ImportUndoReport, resumeD1Import, sha256, undoD1Import, type D1ImportContext } from '../modules/import-kit/src/d1/index';
import { Fault, human, insist, integer, need, rows, stmt, text, type Actor, type Data } from './model';
import { clientListSource, importTargetId, MAPPING_VERSION, NAMESPACE } from './imports/client-list';
import { survivorOf } from './merges';
import { clientTargets } from './imports/target';
import { fieldDefs } from './profiles';
import { importColumns, KARBON_VERSION, MAPPED_VERSION } from './imports/mapped-source';
import { KARBON_FORMAT } from './imports/karbon';
import { prepareMapped } from './imports/mapped-matching';
import { MARKETING_ATTESTATION } from './imports/marketing';
import { mappedTargets } from './imports/mapped-target';
import { karbonWorkImport } from './imports/karbon-work';

const ERASED_SOURCE = 'This file contains an erased import record. Remove it from the source before importing again.';

function authority(actor: Actor) {
  need(actor, 'owner'); human(actor);
  return { sql: "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND role='owner' AND status='active')", params: [actor.id, actor.email] };
}
export function importContext(db: D1Database, actor: Actor, version = MAPPING_VERSION): D1ImportContext {
  const guard = authority(actor);
  return {
    destination: 'main', namespace: NAMESPACE, mappingVersion: version, reversalPolicy: 'preserve-conflicts',
    storage: { database: db, targets: version === MAPPING_VERSION ? clientTargets : mappedTargets },
    // Role custody survives installation export/restore; each operation still
    // checks the current native owner row inside Base's atomic transaction.
    authorization: { principalId: 'role:owner', predicate: () => guard }, batchSize: 20, maxBatches: 2,
  };
}

export async function importAction(db: D1Database, actor: Actor, op: string, body: Data) {
  try { return await action(db, actor, op, body); }
  catch (error) {
    if (error instanceof Fault) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (['IMPORT_JOB_NOT_FOUND', 'JOB_BINDING_MISMATCH'].includes(message)) throw new Fault('Import job not found', 404);
    if (message === 'IMPORT_SOURCE_ERASED') throw new Fault(ERASED_SOURCE, 409);
    if (['SOURCE_ID_CONTENT_CONFLICT', 'NATIVE_EDIT_CONFLICT', 'TARGET_REVISION_CONFLICT'].includes(message)) throw new Fault('This client already exists with different details or has been edited. Reconcile the client before importing it again.', 409);
    if (message === 'UNDO_REQUIRES_COMPLETED_IMPORT') throw new Fault('Resume the import to completion before undoing it', 409);
    if (/IMPORT_ATOMIC_GUARD|IMPORT_FINAL_GUARD/.test(message)) throw new Fault('Import authority, data or erased marketing consent changed. Refresh before continuing.', 409);
    throw error;
  }
}

async function action(db: D1Database, actor: Actor, op: string, body: Data) {
  authority(actor);
  insist(body && typeof body === 'object' && !Array.isArray(body), 'Supply an import JSON object');
  if (op === 'karbon-preview' || op === 'karbon-commit') return karbonWorkImport(db, actor, op === 'karbon-preview' ? 'preview' : 'commit', body);
  if (op === 'columns') return importColumns(body.csv, await fieldDefs(db));
  if (op === 'preview' || op === 'commit') {
    insist(body.format === undefined || body.format === KARBON_FORMAT, 'Choose a supported import format');
    const karbon = body.format === KARBON_FORMAT;
    const mapped = karbon || body.mapping !== undefined;
    const defs = await fieldDefs(db);
    const { source, mapping, summary, clients, ...extra } = mapped ? await prepareMapped(db,body,defs,actor.email) : clientListSource(body.csv, body.filename, defs);
    const ctx = importContext(db, actor, mapping.version);
    const plan = await planD1Import(source, mapping, ctx);
    const checked = karbon ? await rows(db, `SELECT i.value AS identity,s.source_hash,s.effects_hash,e.identity IS NOT NULL AS erased
      FROM json_each(?) i LEFT JOIN ik_sources s ON s.identity=i.value
      LEFT JOIN ik_d1_erased_sources e ON e.destination=? AND e.identity=i.value
      WHERE s.identity IS NOT NULL OR e.identity IS NOT NULL`, JSON.stringify(plan.entries.map(entry => entry.identity)), ctx.destination) : [];
    const erased = checked.some(row => row.erased);
    if (erased) summary.errors.push(ERASED_SOURCE);
    if (summary.errors.length === 0 && checked.length) {
      const entries = new Map(plan.entries.map(entry => [entry.identity, entry]));
      for (const row of checked) {
        const entry = entries.get(row.identity)!;
        if (row.source_hash !== entry.source.payloadHash || row.effects_hash !== sha256(canonicalJson(entry.effects))) {
          const client = clients.find(client => client.sourceId === entry.source.sourceId);
          summary.errors.push(`${client?.name ?? 'Karbon client'}: this source was already imported with different details. Reconcile it in Clients before continuing.`);
        }
      }
    }
    // Each row shows the client it already matches: the one it created, or that client's merge survivor.
    const matched = mapped ? clients : await Promise.all(clients.map(async c => ({ ...c, matches: await survivorOf(db, importTargetId(c.sourceId)) ?? null })));
    const review = { fingerprint: plan.fingerprint, mappingVersion: mapping.version, counts: plan.counts, summary, clients: matched, diagnostics: plan.diagnostics, marketing: 'marketing' in extra ? extra.marketing : [], marketingAttestation: MARKETING_ATTESTATION };
    if (op === 'preview') return review;
    insist(!erased, ERASED_SOURCE, 409);
    insist(summary.errors.length === 0 && plan.counts.rejected === 0 && plan.counts.mapped > 0, 'Resolve the import errors before importing', 409);
    insist(body.fingerprint === plan.fingerprint, 'The file changed since preview; preview it again before committing', 409);
    insist(!('marketing' in extra && (extra.marketing as Data[]).some(e => e.kind === 'grant')) || body.marketingAttested === true, 'The principal must attest to the separately previewed marketing opt-ins at commit', 409);
    // Keep an undone job and its evidence; a deliberate later re-import is a
    // new operation. Concurrent identical commits share the same operation key.
    const undone = await stmt(db, "SELECT COUNT(*) AS n FROM ik_jobs WHERE destination='main' AND namespace=? AND fingerprint=? AND state='undone'", NAMESPACE, plan.fingerprint).first<{ n: number }>();
    const job = await createD1ImportJob(plan, { ...ctx, reviewedFingerprint: body.fingerprint, operationKey: `${NAMESPACE}:${plan.fingerprint}:${undone?.n ?? 0}` });
    return { ...review, job: await applyD1ImportBatches(job.id, ctx) };
  }
  insist(['status', 'resume', 'undo'].includes(op), 'Unknown import action', 404);
  const id = text(body.id, 'Import job ID', 100);
  const stored = await stmt(db, "SELECT mapping_version FROM ik_jobs WHERE id=? AND destination='main' AND namespace=? AND principal_id='role:owner'",id,NAMESPACE).first<{mapping_version:string}>();
  insist(stored && [MAPPING_VERSION,MAPPED_VERSION,KARBON_VERSION].includes(stored.mapping_version),'Import job not found',404);
  if(body.mappingVersion !== undefined) insist(body.mappingVersion===stored.mapping_version,'Import mapping version does not match',409);
  const ctx=importContext(db,actor,stored.mapping_version);
  if (op === 'resume') return { job: await resumeD1Import(id, ctx) };
  if (op === 'undo') return { job: await undoD1Import(id, ctx) };
  const offset = body.offset === undefined ? 0 : integer(body.offset, 'Undo report offset');
  const limit = body.limit === undefined ? 100 : integer(body.limit, 'Undo report limit', 1, 1000);
  return { job: await readD1ImportJob(id, ctx), originals: await readD1ImportOriginals(id, ctx), undo: await readD1ImportUndoReport(id, ctx, { offset, limit }) };
}

export async function importState(db: D1Database, actor: Actor) {
  const guard = authority(actor);
  const results = await db.batch<Data>([
    stmt(db, `SELECT CASE WHEN (${guard.sql}) THEN 1 ELSE 0 END AS ok`, ...guard.params),
    stmt(db, `SELECT id,mapping_version AS mappingVersion,fingerprint,state,checkpoint,total,error FROM ik_jobs WHERE destination='main' AND namespace=? AND principal_id='role:owner' AND (${guard.sql}) ORDER BY rowid DESC`, NAMESPACE, ...guard.params),
    stmt(db, `SELECT CASE WHEN (${guard.sql}) THEN 1 ELSE 0 END AS ok`, ...guard.params),
  ]);
  insist(results[0].results[0]?.ok === 1 && results[2].results[0]?.ok === 1, 'Only the active owner can view imports', 403);
  return { jobs: results[1].results };
}
