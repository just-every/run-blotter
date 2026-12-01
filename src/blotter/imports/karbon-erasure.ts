import { packGuards } from '../../modules/import-kit/src/d1/budget';
import { authority, finalAuthority, readonlyChecks } from '../../modules/import-kit/src/d1/database';
import { targetErasure } from '../../modules/import-kit/src/d1/erasure';
import { importContext } from '../imports';
import { rows, stmt, type Actor } from '../model';
import { KARBON_RECORD, KARBON_VERSION } from './mapped-source';

/** Use Base's source tombstones and original withdrawal in the native erasure transaction. */
export async function karbonErasure(db: D1Database, actor: Actor, clientId: string) {
  const context = { ...importContext(db, actor, KARBON_VERSION), originalErasurePolicy: 'withdraw-affected-artifacts' as const };
  const family = await rows(db, `WITH RECURSIVE family(id) AS (
    SELECT ? UNION SELECT c.id FROM b_clients c JOIN family f ON c.merged_into=f.id
  ) SELECT id FROM family`, clientId);
  const clientIds = new Set(family.map(row => row.id));
  // One native client can have several source keys. A single tombstone binds
  // all of those source records, including records whose imports were undone.
  const result = await targetErasure({ kind: 'client-bundle', id: 'karbon-erasure:' + clientId }, context, {
    source: record => record.kind === KARBON_RECORD && record.payload !== null && typeof record.payload === 'object'
      && 'clientId' in record.payload && clientIds.has(record.payload.clientId),
  });
  const originals = result.jobs.length ? await rows(db, `SELECT j.id,j.fingerprint,
    EXISTS(SELECT 1 FROM ik_d1_original_chunks c WHERE c.job_id=j.id AND c.kind='artifact') AS retained
    FROM ik_jobs j WHERE j.id IN (SELECT value FROM json_each(?)) ORDER BY j.id`, JSON.stringify(result.jobs)) : [];
  const prepare = (statements: typeof result.before) => statements.map(({ sql, params }) => stmt(db, sql, ...(params ?? [])));
  return {
    count: result.decisions.length,
    originals: originals.filter(row => row.retained).length,
    snapshot: originals.map(row => [row.id, row.fingerprint]),
    before: prepare(packGuards([authority(context, 'erase'), ...result.before])),
    after: prepare([...packGuards([...result.decisions.length ? result.after : [], { sql: 'DELETE FROM ik_d1_assertions' }]), ...readonlyChecks(result.final), finalAuthority(context, 'erase')]),
  };
}
