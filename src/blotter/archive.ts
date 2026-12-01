import { agentCustodyHeld } from './agent-door/custody.ts';
// Whole-practice archive and restore on Base portability, and file erasure that
// fences older archives. Adapted from just-every/run-satchel src/satchel/archive.ts (MIT).
import { ensureLegacyContacts } from './client-contacts';
import { prospectHolds, prospectHoldSql, refuseHeld } from './client-retention';
import { requireAcknowledgement, restoreJournal, withReport } from './erasure-restore';
import { createPortability, readArchive } from '@runeditrun/rer/modules/portability';
import policy from './archive-policy.mjs';
import { atomic, audit, guard, human, insist, job, need, now, rows, stmt, text, type Actor, type Data } from './model';

// Source erasure cascades through drafts, decisions and reply reviews. A held
// selected attachment must preserve that evidence even when the source is separate.
const heldSourceDrafts = `SELECT m.id,m.reason,m.owner FROM b_ai_drafts d
  JOIN b_ai_requests r ON r.id=d.request_id
  LEFT JOIN b_ai_reply_reviews v ON v.draft_id=d.id
  JOIN b_retention_marks m ON m.kind='hold' AND m.released_at IS NULL
  WHERE r.source_kind='document' AND r.source_id=? AND (
    (m.scope='client' AND m.client_id=d.client_id)
    OR (m.scope='class' AND m.class='derived_ai' AND (m.client_id IS NULL OR m.client_id=d.client_id))
    OR (m.scope='job' AND m.target_id=d.job_id)
    OR (m.scope='file' AND m.target_id=r.source_id)
    OR EXISTS(SELECT 1 FROM json_each(v.attachments) a JOIN b_files f ON f.id=json_extract(a.value,'$.id')
      WHERE (m.scope='file' AND m.target_id=f.id) OR (m.scope='job' AND m.target_id=f.job_id)))`;

export async function backup(db: D1Database, actor: Actor) {
  human(actor); need(actor, 'owner');
  const service = await createPortability({ db, policy }), exportId = await service.exports.create(actor.id);
  try {
    let status = await service.exports.advance(exportId);
    while (status.phase !== 'complete') status = await service.exports.advance(exportId);
    const bytes = await new Response(await service.exports.download(exportId)).arrayBuffer();
    await atomic(db, actor, [audit(db, actor, 'archive.downloaded', 'archive', `${bytes.byteLength} bytes`)]);
    return new Response(bytes, { headers: { 'content-type': 'application/x-ndjson', 'content-disposition': 'attachment; filename="blotter.rer"', 'cache-control': 'no-store' } });
  } finally { await service.exports.abort(exportId); }
}

export async function restore(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner');
  insist(body.confirm === 'RESTORE', 'Type RESTORE to confirm an empty-destination restore');
  let journal = body.journal;
  if (typeof journal === 'string' && journal) {
    const parts = readArchive(new Response(text(journal, 'Later archive', 64_000_000)).body!);
    try { journal = (await parts.next()).value; }
    finally { await parts.return(undefined); }
    insist(journal?.kind === 'manifest', 'Supply a newer practice archive');
  }
  const laterJournal = restoreJournal(journal), acknowledged = requireAcknowledgement(laterJournal, body.acknowledge);
  const source = text(body.archive, 'Archive', 64_000_000), service = await createPortability({ db, policy });
  const records = [];
  for await (const record of readArchive(new Response(source).body!)) records.push(record);
  let importId: string | undefined;
  try {
    for (const item of records) {
      if (item.kind === 'manifest') importId = await service.imports.create(item, actor.id);
      else if (item.kind === 'part') { insist(importId, 'Missing archive manifest'); await service.imports.uploadPart(importId, item.index, item); }
      else { insist(importId, 'Missing archive manifest'); const result = await service.imports.finalize(importId, { archiveHash: item.archiveHash, contentHash: item.contentHash, laterJournal }); await ensureLegacyContacts(db); return withReport(result, actor, acknowledged); }
    }
    throw new Error('Incomplete archive');
  } catch (error) { if (importId) await service.imports.abort(importId); throw error; }
}

/** Erase an uploaded file's bytes. Its name, hash and history remain; older archives are fenced. */
export async function eraseFile(db: D1Database, actor: Actor, fileId: string, body: Data) {
  human(actor); need(actor, 'owner');
  insist(!await agentCustodyHeld(db),'Agent evidence is retained: file erasure is held until retained decision evidence can be redacted atomically',409);
  const letter = await stmt(db, 'SELECT * FROM b_engagements WHERE id=?', fileId).first<Data>();
  if (letter) return eraseLetter(db, actor, letter, body);
  const intake = await stmt(db, 'SELECT * FROM b_prospect_files WHERE id=?', fileId).first<Data>();
  const regular = await stmt(db, 'SELECT * FROM b_files WHERE id=?', intake?.job_file_id ?? fileId).first<Data>();
  const file = regular ?? intake;
  let unconvertedProspect: string | null = null;
  insist(file, 'File not found', 404);
  if (regular) await job(db, actor, file.job_id);
  insist(!file.erased_at, 'This file was already erased', 409);
  // ERASURE-002: inside a hold this door is refused, naming the hold.
  if (regular) await refuseHeld(db, { clientIds: [String((await stmt(db, 'SELECT client_id FROM b_jobs WHERE id=?', file.job_id).first<Data>())?.client_id)], jobId: file.job_id, fileId: file.id, cls: 'signed_work' }, 'Erasing this file');
  else {
    const owner = await stmt(db, 'SELECT client_id FROM b_prospects WHERE id=?', intake!.prospect_id).first<Data>();
    if (owner?.client_id) await refuseHeld(db, { clientIds: [String(owner.client_id)], cls: 'prospect' }, 'Erasing this intake file');
    else {
      unconvertedProspect = String(intake!.prospect_id);
      const holds = await prospectHolds(db, unconvertedProspect);
      insist(!holds.length, `Erasing this intake file is refused: legal hold (${holds.map(h => `${h.reason}; owner ${h.owner}`).join('; ')}). Release the hold first.`, 409);
    }
  }
  if (regular && await stmt(db, 'SELECT 1 FROM b_efile_authorizations WHERE file_id=? AND erased_at IS NULL', file.id).first())
    await refuseHeld(db, { clientIds: [String((await stmt(db, 'SELECT client_id FROM b_jobs WHERE id=?', file.job_id).first<Data>())?.client_id)], jobId: file.job_id, fileId: file.id, cls: 'efile_auth' }, 'Erasing this unsigned 8879 original');
  const heldDrafts = await rows(db, heldSourceDrafts, file.id);
  insist(!heldDrafts.length, `Erasing this file is refused: derived AI evidence is inside ERASURE-002 ${heldDrafts.map(m => `hold ${String(m.id).slice(0,8)} (${m.reason}; owner ${m.owner})`).join('; ')}. Release the hold first.`, 409);
  insist(body.confirm === file.name, 'Type the file name to confirm erasing its bytes');
  const reason = text(body.reason, 'Erasure reason', 1000), service = await createPortability({ db, policy });
  const intakeCheck = `EXISTS(SELECT 1 FROM b_prospect_files f JOIN b_prospects p ON p.id=f.prospect_id
    WHERE f.id=? AND f.job_file_id IS NULL AND f.erased_at IS NULL AND p.client_id IS NULL AND p.erased_at IS NULL)
    AND NOT EXISTS(${prospectHoldSql})`;
  const [unheld, release] = unconvertedProspect
    ? guard(db, `NOT EXISTS(${heldSourceDrafts}) AND ${intakeCheck}`, file.id, file.id, unconvertedProspect)
    : guard(db, `NOT EXISTS(${heldSourceDrafts})`, file.id);
  await atomic(db, actor, [
    unheld,
    regular ? stmt(db, 'UPDATE b_files SET content_base64=NULL,erased_at=?,erased_by=?,erase_reason=? WHERE id=? AND erased_at IS NULL', now(), actor.email, reason, file.id)
      : stmt(db, 'UPDATE b_prospect_files SET content_base64=NULL,erased_at=? WHERE id=? AND erased_at IS NULL', now(), file.id),
    stmt(db, 'DELETE FROM b_file_text WHERE file_id=?', file.id),
    stmt(db, "UPDATE b_efile_authorizations SET original_base64=NULL,roster='[]',file_name='[erased]',intent_sha256=NULL,erased_at=? WHERE file_id=? AND erased_at IS NULL", now(), file.id),
    stmt(db, "DELETE FROM b_ai_drafts WHERE request_id IN (SELECT id FROM b_ai_requests WHERE source_kind='document' AND source_id=?)", file.id),
    ...await service.redactionStatements(), ...await service.invalidateTransfersStatements(),
    audit(db, actor, 'file.erased', file.id, reason),
    release,
  ]);
  return { id: file.id, erased: true };
}

/** A practitioner-recorded signed letter's bytes (ERASURE-002): refused inside a hold; the record, signers, date and SHA-256 stay. */
async function eraseLetter(db: D1Database, actor: Actor, letter: Data, body: Data) {
  insist(!letter.erased_at, 'This file was already erased', 409);
  await refuseHeld(db, { clientIds: [letter.client_id], engagementId: letter.id, cls: 'engagement' }, 'Erasing this engagement letter');
  insist(body.confirm === letter.name, 'Type the file name to confirm erasing its bytes');
  const reason = text(body.reason, 'Erasure reason', 1000), service = await createPortability({ db, policy });
  await atomic(db, actor, [
    stmt(db, 'UPDATE b_engagements SET content_base64=NULL,erased_at=? WHERE id=? AND erased_at IS NULL', now(), letter.id),
    ...await service.redactionStatements(), ...await service.invalidateTransfersStatements(),
    audit(db, actor, 'file.erased', letter.id, reason)]);
  return { id: letter.id, erased: true };
}
