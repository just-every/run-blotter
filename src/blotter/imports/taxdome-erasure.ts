import { readonlyChecks } from '../../modules/import-kit/src/d1/database';
import { targetErasure } from '../../modules/import-kit/src/d1/erasure';
import { clientImportContext } from '../imports';
import { integrationFamilySql } from '../integration-policy';
import { rows, stmt, type Actor, type Data } from '../model';
import { importTargetId, NAMESPACE } from './client-list';
import { MAPPED_VERSION } from './mapped-source';
import { TAXDOME_ACCOUNT_PREFIX } from './taxdome-accounts';

export const TAXDOME_ERASURE_LABEL = 'TaxDome account import history and original CSV copies for this client';

export async function taxDomeErasure(db: D1Database, actor: Actor, clientId: string) {
  if (!await stmt(db, "SELECT 1 FROM ik_jobs WHERE destination='main' AND namespace=? AND mapping_version=? LIMIT 1", NAMESPACE, MAPPED_VERSION).first()) return;
  const family = new Set((await rows(db, `SELECT id FROM ${integrationFamilySql('?')}`, clientId)).map(row => row.id));
  const context = {
    ...clientImportContext(db, actor, MAPPED_VERSION),
    originalErasurePolicy: 'withdraw-affected-artifacts',
  } as const;
  // An account may have created a client, matched a native one, or since merged.
  // Use the exact source identity or reviewed destination, never a shared name.
  const prepared = await targetErasure({ kind: 'client-bundle', id: 'erased-client:' + clientId }, context, {
    source: record => {
      if (record.namespace !== NAMESPACE || record.kind !== 'entity-contacts' || !record.sourceId.startsWith(TAXDOME_ACCOUNT_PREFIX)) return false;
      const decision = (record.payload as Data).decision;
      return decision?.action === 'match' ? family.has(decision.clientId) : family.has(importTargetId(record.sourceId));
    },
  });
  if (!prepared.decisions.length) return;
  const bind = ({ sql, params = [] }: { sql: string; params?: unknown[] }) => stmt(db, sql, ...params);
  return {
    jobs: prepared.jobs,
    records: prepared.decisions.length,
    before: prepared.before.map(bind),
    after: [
      ...prepared.after.map(bind),
      stmt(db, 'DELETE FROM ik_d1_assertions'),
      ...readonlyChecks([...prepared.final, context.authorization.predicate('erase', 'main')]).map(bind),
    ],
  };
}
