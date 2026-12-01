import { accessActor } from './permissions';
import type { LaterJournal } from '@runeditrun/rer/modules/portability';
// ERASURE-002 restore fence, destination side (ct 22 Oct 2026). A destination that knows no later
// erasure can still be handed an archive made before one. Without the newer erasure journal the
// principal must acknowledge that the erasure history is unverified; the acknowledgment is
// recorded in the import report and the audit log. With the journal, Base refuses a stale archive.
import { atomic, audit, insist, now, type Actor, type Data } from './model';

/** Both the downloaded erasure journal and a newer archive's manifest carry a checkpoint. */
export function restoreJournal(input: unknown): LaterJournal | undefined {
  if (input == null || input === '') return undefined;
  const value = input as Partial<LaterJournal> & { tombstones?: string[] };
  const journal = value.journal ?? value.tombstones;
  const { sourceIdentity, epoch } = value;
  insist(typeof sourceIdentity === 'string' && sourceIdentity && typeof epoch === 'number' && Number.isSafeInteger(epoch) && epoch >= 0 &&
    Array.isArray(journal) && journal.every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)),
    'Supply a valid Blotter erasure journal or a newer practice archive');
  return { sourceIdentity, epoch, journal };
}

export const UNVERIFIED = 'erasure history unverified: supply your latest erasure journal';

/** Throws unless a newer journal accompanies the restore or the principal acknowledged the unverified history. */
export function requireAcknowledgement(journal: unknown, acknowledge: unknown) {
  if (journal) return null;
  insist(acknowledge === UNVERIFIED, `This restore cannot verify that nothing was erased after the archive was made. Supply your latest erasure journal, or acknowledge: "${UNVERIFIED}"`, 409);
  return UNVERIFIED;
}
/** The import report: what was acknowledged, by whom, when. */
export const withReport = (result: Data, actor: Actor, acknowledged: string | null) => acknowledged
  ? { ...result, erasureHistory: { status: 'unverified', acknowledgment: acknowledged, acknowledgedBy: actor.email, acknowledgedAt: now() } } : { ...result, erasureHistory: { status: 'journal supplied' } };
export const acknowledgementAudit = (db: D1Database, actor: Actor, acknowledged: string | null, importId: string) =>
  acknowledged ? [audit(db, actor, 'archive.restore_unverified', 'archive:' + importId, acknowledged)] : [];
export const recordAcknowledgement = async (db: D1Database, actor: Actor, acknowledged: string | null, importId: string) => { if (acknowledged) await atomic(db, await accessActor(db,actor), acknowledgementAudit(db, actor, acknowledged, importId)); };
