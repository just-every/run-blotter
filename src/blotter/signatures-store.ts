// Shared scope, race fences and attributable signature events.
import { atomic, audit, guard, human, id, insist, job, need, now, rows, stmt, visibleJobSql, visibleJobParams, type Actor, type Data } from './model';
export async function signatureRecord(db:D1Database,requestId:string) {
  const r=await stmt(db,'SELECT s.*,j.client_id,c.erased_at client_erased_at FROM b_signatures s JOIN b_jobs j ON j.id=s.job_id JOIN b_clients c ON c.id=j.client_id WHERE s.id=?',requestId).first<Data>();
  insist(r,'Signature request not found',404);return r;
}
export async function staffSignature(db:D1Database,actor:Actor,requestId:string,write=false) {
  need(actor,'owner','reviewer','preparer');if(write){human(actor);insist(!actor.automation,'A person must approve signature requests',403);}
  const r=await signatureRecord(db,requestId);await job(db,actor,r.job_id);
  if(write&&r.retention_class==='engagement')need(actor,'owner');
  // Erased-client retained evidence has a separate principal-only door.
  if(r.client_erased_at)need(actor,'owner');return r;
}
export const signerRows=(db:D1Database,r:Data)=>rows(db,'SELECT * FROM b_signature_signers WHERE request_id=? AND attempt=? ORDER BY ordinal',r.id,r.attempt);
export function sameRequest(db:D1Database,r:Data,actor?:Actor) {
  return guard(db,`EXISTS(SELECT 1 FROM b_signatures s JOIN b_jobs ON b_jobs.id=s.job_id JOIN b_clients c ON c.id=b_jobs.client_id
    WHERE s.id=? AND s.revision=? ${actor?`AND ${visibleJobSql}`:''})`,r.id,r.revision,...(actor?visibleJobParams(actor):[]));
}
export function openSignatureJob(db:D1Database,jobId:string,actor:Actor) {
  return guard(db,`EXISTS(SELECT 1 FROM b_jobs JOIN b_clients c ON c.id=b_jobs.client_id WHERE b_jobs.id=? AND b_jobs.status<>'signed_off' AND c.lifecycle='active' AND c.merged_into IS NULL AND c.erased_at IS NULL AND ${visibleJobSql})
    AND (?='owner' OR NOT EXISTS(SELECT 1 FROM b_access_members WHERE email=? AND read_only=1))`,jobId,...visibleJobParams(actor),actor.role,actor.email);
}
// Every frozen signer must still be authorized before this attempt can accept a signature.
export const currentSignatureRoster = (client:string,request:string,attempt:string) => `NOT EXISTS (
  SELECT 1 FROM b_signature_signers signer LEFT JOIN b_client_contacts contact ON contact.id=signer.contact_id AND contact.client_id=${client}
  WHERE signer.request_id=${request} AND signer.attempt=${attempt} AND (
    (signer.signer_kind='contact' AND (contact.id IS NULL OR contact.revision<>signer.contact_revision OR contact.active<>1 OR contact.authorized<>1
      OR contact.signer<>1 OR contact.portal<>1 OR contact.request_consent<>1))
    OR (signer.signer_kind='staff' AND NOT EXISTS(SELECT 1 FROM b_members m WHERE m.email=signer.email AND m.active=1 AND m.role IN ('owner','reviewer','preparer'))
      AND NOT EXISTS(SELECT 1 FROM oa_operators o WHERE o.email=signer.email AND o.role='owner' AND o.status='active'))))`;
export function signatureEvent(db:D1Database,r:Data,action:string,actor:string,detail:string,contactId:string|null=null,at=now(),eventId:string=id()) {
  return [stmt(db,'INSERT INTO b_signature_events(id,request_id,attempt,action,actor,contact_id,detail,at) VALUES(?,?,?,?,?,?,?,?)',eventId,r.id,r.attempt,action,actor,contactId,detail,at),
    stmt(db,'INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,?,?)',id(),actor,'signature.'+action,r.job_id,JSON.stringify({requestId:r.id,attempt:r.attempt,contactId,detail,source:`/api/blotter/signatures/${r.id}/files/${action==='completed'?'signed':'original'}`}),at),
    // The established notification dispatcher applies live job authority, event
    // preferences, quiet hours and deduplication to this safe summary.
    ...(['signed','declined','completed'].includes(action)?[stmt(db,`INSERT OR IGNORE INTO b_notifications(id,to_email,kind,job_id,summary,delivery,created_at)
      VALUES(?,?,'signature',?,'Signature request updated','deferred: outside firm notification hours',?)`,'signature:'+eventId,r.requester_email,r.job_id,at)]:[])];
}
export async function signatureDetail(db:D1Database,actor:Actor,requestId:string) {
  const r=await staffSignature(db,actor,requestId);
  if(r.client_erased_at)await audit(db,actor,'signature.retained_read',r.job_id,JSON.stringify({requestId:r.id,note:'Principal read retained signed document'})).run();
  const {source_base64,signed_base64,certificate_base64,...safe}=r;
  return {...safe,fields:JSON.parse(r.fields),pages:JSON.parse(r.pages),signers:await signerRows(db,r),events:await rows(db,'SELECT * FROM b_signature_events WHERE request_id=? ORDER BY at,id',r.id),deliveries:await rows(db,'SELECT * FROM b_signature_deliveries WHERE request_id=? ORDER BY sent_at,id',r.id),attestations:await rows(db,'SELECT * FROM b_signature_attestations WHERE request_id=? ORDER BY attempt,contact_id',r.id),hasSigned:!!signed_base64,hasCertificate:!!certificate_base64};
}
const openSignatureOwnership = `FROM b_signatures s CROSS JOIN (SELECT ? AS email) leaver LEFT JOIN oa_operators o ON o.email=leaver.email
  WHERE s.status IN ('draft','pending','declined','held') AND (s.requester_email=leaver.email OR (s.status='pending' AND s.reminder_set_by=o.id AND s.reminder_hours IS NOT NULL))`;

export async function pendingSignatures(db:D1Database,email:string) {
  return rows(db,`SELECT s.id,s.title,s.job_id,s.status,s.revision,s.attempt, s.requester_email=leaver.email AS move_requester,
    CASE WHEN s.status='pending' AND s.reminder_set_by=o.id THEN s.reminder_hours END AS move_reminder_hours
    ${openSignatureOwnership} ORDER BY s.created_at,s.id`,email);
}
/** Include the returned statements in offboarding's own atomic approval batch. */
export function transferSignatures(db:D1Database,actor:Actor,pending:Data[],from:string,to:string,operatorId:string|null) {
  const [unchanged,counted]=guard(db,`(SELECT count(*) ${openSignatureOwnership})=?`,from,pending.length);
  return [unchanged,...pending.flatMap(r=>{
    const [check,done]=guard(db,'EXISTS(SELECT 1 FROM b_signatures WHERE id=? AND revision=?)',r.id,r.revision);
    return [check,stmt(db,`UPDATE b_signatures SET requester_email=CASE WHEN ? THEN ? ELSE requester_email END,
      reminder_set_by=CASE WHEN ? THEN ? ELSE reminder_set_by END,revision=? WHERE id=?`,r.move_requester,to,Number(!!r.move_reminder_hours),operatorId,id(),r.id),
    ...(r.move_requester?signatureEvent(db,r,'transferred',actor.email,`offboarding ${from}: pending request to ${to}`):[]),
    ...(r.move_reminder_hours?signatureEvent(db,r,'reminders_transferred',actor.email,`offboarding ${from}: scheduled reminders to ${to}`):[]),done];
  }),counted];
}
export async function voidSignature(db:D1Database,actor:Actor,requestId:string,reason:string,revision:string) {
  const r=await staffSignature(db,actor,requestId,true);insist(r.revision===revision,'Request changed; refresh',409);
  insist(!['completed','voided'].includes(r.status),'This request cannot be voided',409);
  const [check,done]=sameRequest(db,r,actor);
  await atomic(db,actor,[check,stmt(db,"UPDATE b_signatures SET status='voided',void_reason=?,revision=? WHERE id=?",reason,id(),r.id),...signatureEvent(db,r,'voided',actor.email,reason),audit(db,actor,'signature.voided_reason',r.job_id,reason),done]);return {id:r.id,status:'voided'};
}
