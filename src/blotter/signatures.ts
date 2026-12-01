import { requireClient } from './permissions';
// Staff create immutable document/field versions, then explicitly send, resend or void.
import { runtimeBindings, type Bindings } from '../auth.server';
import { recipientFor, contactGuard } from './client-recipients';
import { decodeFile, issueLink, sendMail } from './documents';
import { base64, preparePdf } from './signatures-pdf';
import { currentSignatureRoster, openSignatureJob, sameRequest, signatureDetail, signatureEvent, signerRows, staffSignature, voidSignature } from './signatures-store';
import { accessActor, canAccessClient } from './permissions';
import { classifyForm } from './signatures-forms';
import { staffRef } from './signatures-staff';
import { isLanguage, tr, type Key } from '../i18n/catalog';
import { atomic, digest, Fault, guard, human, id, insist, integer, job, need, now, rows, stmt, text, type Actor, type Data, type Role } from './model';
export { signatureDetail, pendingSignatures, transferSignatures } from './signatures-store';

export async function jobSignatures(db:D1Database,actor:Actor,jobId:string) {
  need(actor,'owner','reviewer','preparer');await job(db,actor,jobId);
  return rows(db,'SELECT id,title,status,mode,attempt,requester_email,created_at,sent_at,completed_at,revision,signed_sha256,certificate_sha256,erased_at FROM b_signatures WHERE job_id=? AND EXISTS(SELECT 1 FROM b_jobs j JOIN b_clients c ON c.id=j.client_id WHERE j.id=b_signatures.job_id AND c.erased_at IS NULL) ORDER BY created_at,id',jobId);
}
export async function clientSignatures(db:D1Database,actor:Actor,clientId:string) {
  await requireClient(db,actor,clientId);
  need(actor,'owner','reviewer','preparer');
  const jobs=await rows(db,"SELECT id FROM b_jobs WHERE client_id=? AND EXISTS(SELECT 1 FROM b_clients c WHERE c.id=b_jobs.client_id AND c.erased_at IS NULL) AND (? IN ('owner','reviewer') OR preparer_email=?)",clientId,actor.role,actor.email);
  insist(jobs.length||actor.role!=='preparer','Client not found',404);
  return rows(db,'SELECT s.id,s.job_id,s.title,s.status,s.mode,s.attempt,s.requester_email,s.completed_at,s.revision,s.signed_sha256,s.certificate_sha256 FROM b_signatures s WHERE s.job_id IN (SELECT value FROM json_each(?)) ORDER BY s.created_at,s.id',JSON.stringify(jobs.map(j=>j.id)));
}
/** A staff member who may sign as a representative: an active practice member or the principal who holds the client and may work. */
async function staffSigner(db:D1Database,actor:Actor,clientId:string,address:string) {
  const email=address.trim().toLowerCase();
  const member=await stmt(db,"SELECT m.email,m.name FROM b_members m WHERE m.email=? AND m.active=1 UNION SELECT o.email,o.display_name FROM oa_operators o WHERE o.email=? AND o.role='owner' AND o.status='active'",email,email).first<Data>();
  insist(member&&await canAccessClient(db,email,clientId)&&!await stmt(db,'SELECT 1 FROM b_access_members WHERE email=? AND read_only=1',email).first(),'A staff signer must be an active member with working access to this client',409);
  return {email,name:String(member!.name||email)};
}
export async function prepareSignatureDraft(db:D1Database,actor:Actor,jobId:string,body:Data,documentKind:'uploaded'|'engagement-proposal'='uploaded') {
  human(actor);need(actor,'owner','reviewer','preparer');insist(!actor.automation,'A person must approve signature requests',403);
  const j=await job(db,actor,jobId),title=text(body.title,'Document title',200),formKind=text(body.formKind??'general','Form kind',100);
  insist(body.requiresKba===undefined||typeof body.requiresKba==='boolean','Requires KBA must be true or false');
  insist(!body.requiresKba,'This form requires the SIGN-001 KBA provider. Electronic signing is unavailable until it is configured.',409);
  const mode=body.mode;insist(mode==='sequential'||mode==='parallel','Choose sequential or parallel signing');
  insist(Array.isArray(body.contactIds)&&body.contactIds.length>0&&body.contactIds.length<=10&&new Set(body.contactIds).size===body.contactIds.length,'Choose 1–10 distinct signers in order');
  // A signer is a client contact (a portal link) or a staff member named as `staff:<email>` who signs in their own session.
  const people=await Promise.all(body.contactIds.map(async(ref:string)=>{
    if(typeof ref==='string'&&ref.startsWith('staff:')){const m=await staffSigner(db,actor,j.client_id,ref.slice(6));return {staff:true,id:staffRef(m.email),...m,revision:''};}
    return {staff:false,...await recipientFor(db,j.client_id,'signature',text(ref,'Signer'))};
  }));
  insist(people.every((c:Data)=>c.staff||(c.portal&&c.request_consent)),'Every contact signer must have portal permission and request consent',409);
  const file=decodeFile(body.file??{});insist(file.mime==='application/pdf','Choose a PDF');
  // Uploaded forms are classified from their own text, regardless of caller labels.
  // Only the server's proposal renderer supplies this internal kind: its terms can
  // reference separate IRS forms without becoming an IRS authorization themselves.
  const kind=documentKind==='engagement-proposal'?{eFile:false,attestation:false}:await classifyForm([formKind,title,file.name],file.bytes);
  insist(!kind.eFile,'This form requires the SIGN-001 KBA provider. Electronic signing is unavailable until it is configured.',409);
  const prepared=await preparePdf(file.bytes,body.fields,people.map((c:Data)=>c.id)),requestId=id(),at=now(),revision=id();
  const contacts=people.filter((c:Data)=>!c.staff),guards=contacts.map((c:Data)=>contactGuard(db,j.client_id,c.id,'signature',c.revision)),[open,done]=openSignatureJob(db,j.id,actor);
  const statements=[open,...guards.map(g=>g[0]),stmt(db,`INSERT INTO b_signatures(id,job_id,title,requester_email,original_requester,mode,status,revision,form_kind,source_name,source_sha256,source_base64,fields,pages,created_at,attestation_required) VALUES(?,?,?,?,?,?,'draft',?,?,?,?,?,?,?,?,?)`,requestId,j.id,title,actor.email,actor.email,mode,revision,formKind,file.name,await digest(file.bytes),base64(file.bytes),JSON.stringify(prepared.fields),JSON.stringify(prepared.pages),at,kind.attestation?1:0),
    ...people.map((c:Data,i:number)=>stmt(db,'INSERT INTO b_signature_signers(request_id,attempt,contact_id,ordinal,contact_revision,name,email,signer_kind) VALUES(?,1,?,?,?,?,?,?)',requestId,c.id,i+1,c.revision??'',c.name,c.email,c.staff?'staff':'contact')),
    ...signatureEvent(db,{id:requestId,job_id:j.id,attempt:1,requester_email:actor.email},'created',actor.email,'Document and PDF fields frozen'),...guards.map(g=>g[1]),done];
  return {requestId,statements};
}
export async function createSignature(db:D1Database,actor:Actor,jobId:string,body:Data) {
  const prepared=await prepareSignatureDraft(db,actor,jobId,body);
  await atomic(db,actor,prepared.statements);
  return signatureDetail(db,actor,prepared.requestId);
}
/** Invitations are claimed once with the request, before contacting the provider.
 * A lost provider result is uncertain and is never silently retried. */
export async function sendSignature(env:Bindings,actor:Actor,requestId:string,body:Data,origin:string) {
  const bindings=runtimeBindings(env),db=bindings.DB,r=await staffSignature(db,actor,requestId,true);
  insist(body.revision===r.revision,'Request changed; refresh',409);
  insist(['draft','declined','held'].includes(r.status),'Only a draft, declined or restored request can be sent',409);
  // Contact signers get a fresh portal invitation; a staff signer signs in their own session and is rechecked as a live member holding the client.
  const old=await signerRows(db,r),people:Data[]=await Promise.all(old.map(async s=>s.signer_kind==='staff'?{staff:true,...await staffSigner(db,actor,r.client_id,s.email),id:s.contact_id,revision:''}:{staff:false,...await recipientFor(db,r.client_id,'signature',s.contact_id)}));
  const contacts=people.filter(c=>!c.staff);
  insist(contacts.every(c=>c.portal&&c.request_consent),'Every contact signer needs portal permission and request consent',409);
  const resend=r.status!=='draft',attempt=resend?r.attempt+1:r.attempt,next={...r,attempt,status:'pending'},at=now(),[same,done]=sameRequest(db,r,actor),[open,closed]=openSignatureJob(db,r.job_id,actor);
  const links=await Promise.all(contacts.map(c=>issueLink(db,actor,r.job_id,origin,c.id))),guards=contacts.map(c=>contactGuard(db,r.client_id,c.id,'signature',c.revision));
  // All selected contacts can review. Sequential completion is enforced on the
  // signing door itself; the invitation plainly describes whose turn it is.
  const deliveries=contacts.map((c,i)=>({id:id(),contact:c,url:links[i].url,ordinal:people.indexOf(c)+1}));
  await atomic(db,actor,[same,open,...guards.map(g=>g[0]),...(resend?people.map((c,i)=>stmt(db,'INSERT INTO b_signature_signers(request_id,attempt,contact_id,ordinal,contact_revision,name,email,signer_kind) VALUES(?,?,?,?,?,?,?,?)',r.id,attempt,c.id,i+1,c.revision,c.name,c.email,c.staff?'staff':'contact')):contacts.map(c=>stmt(db,'UPDATE b_signature_signers SET contact_revision=?,name=?,email=? WHERE request_id=? AND attempt=? AND contact_id=?',c.revision,c.name,c.email,r.id,attempt,c.id))),
    stmt(db,"UPDATE b_signatures SET status='pending',attempt=?,sent_at=?,revision=?,reminder_hours=NULL,reminder_set_at=NULL,reminder_set_by=NULL WHERE id=?",attempt,at,id(),r.id),...links.flatMap(l=>l.statements),
    ...deliveries.map(d=>stmt(db,"INSERT INTO b_signature_deliveries(id,request_id,attempt,contact_id,sent_by,sent_at,delivery) VALUES(?,?,?,?,?,?,'uncertain: provider outcome not recorded')",d.id,r.id,attempt,d.contact.id,actor.email,at)),
    ...signatureEvent(db,next,resend?'resent':'sent',actor.email,resend?'Fresh attempt; previous signatures and decline remain in timeline':'Signer invitations issued'),...guards.map(g=>g[1]),closed,done]);
  const result=[];
  for(const d of deliveries){
    // The invitation reads in the signer's language (PORTAL-005).
    const T=(key:Key,vars:Record<string,string|number>={})=>tr(isLanguage(d.contact.language)?d.contact.language:'en',key,vars);
    const delivery=await sendMail(bindings,d.id,d.contact.email,T('mail.signature.subject'),[T('mail.signature.review',{title:r.title}),d.url,r.mode==='sequential'?T('mail.signature.sequential',{n:d.ordinal,total:people.length}):T('mail.signature.parallel'),T('mail.signature.optional')].join('\n'));
    await stmt(db,'UPDATE b_signature_deliveries SET delivery=? WHERE id=?',delivery,d.id).run();result.push({contactId:d.contact.id,portalUrl:d.url,delivery});
  }
  return {...await signatureDetail(db,actor,r.id),invitations:result};
}
export async function cancelSignature(db:D1Database,actor:Actor,requestId:string,body:Data) {
  return voidSignature(db,actor,requestId,text(body.reason,'Void reason',1000),text(body.revision,'Revision'));
}

/** Scheduling authorizes one reminder for each signer who reaches their turn on this attempt. */
export async function setSignatureReminders(db:D1Database,actor:Actor,requestId:string,body:Data) {
  const r=await staffSignature(db,actor,requestId,true);
  insist(!actor.readOnly,'Read-only staff cannot schedule reminders',403);
  insist(body.revision===r.revision,'Request changed; refresh',409);
  insist(r.status==='pending'&&r.retention_class==='signed_documents','Reminders are available for pending document signature requests',409);
  const hours=body.hours===null?null:integer(body.hours,'Hours before each signer is reminded',1,168);
  if(hours!==null) {
    insist(await stmt(db,"SELECT 1 FROM b_signature_signers WHERE request_id=? AND attempt=? AND signer_kind='contact' AND status='pending'",r.id,r.attempt).first(),'There are no unsigned portal signers on this attempt',409);
  }
  const [same,done]=sameRequest(db,r,actor),[open,closed]=openSignatureJob(db,r.job_id,actor),at=now();
  await atomic(db,actor,[same,open,
    stmt(db,'UPDATE b_signatures SET reminder_hours=?,reminder_set_at=?,reminder_set_by=?,revision=? WHERE id=?',
      hours,hours===null?null:at,hours===null?null:actor.id,id(),r.id),
    ...signatureEvent(db,r,hours===null?'reminders_disabled':'reminders_scheduled',actor.email,
      hours===null?'Signature reminders turned off':`One portal reminder per signer after ${hours} hours of waiting`,null,at),
    closed,done]);
  return signatureDetail(db,actor,r.id);
}

// The same eligibility predicate selects due work and fences the external-mail claim.
// A sequential signer waits for all predecessors, including staff representatives.
const dueSignatureReminders = `
  FROM b_signatures r JOIN b_jobs j ON j.id=r.job_id JOIN b_clients client ON client.id=j.client_id
  JOIN b_signature_signers s ON s.request_id=r.id AND s.attempt=r.attempt
  JOIN b_client_contacts c ON c.id=s.contact_id AND c.client_id=j.client_id AND c.revision=s.contact_revision
  LEFT JOIN b_signature_attestations a ON a.request_id=r.id AND a.attempt=r.attempt AND a.contact_id=c.id
  WHERE r.status='pending' AND r.retention_class='signed_documents' AND r.erased_at IS NULL AND r.reminder_hours IS NOT NULL
    AND j.status<>'signed_off' AND client.lifecycle='active' AND client.merged_into IS NULL AND client.erased_at IS NULL
    AND s.status='pending' AND s.signer_kind='contact' AND c.active=1 AND c.authorized=1 AND c.signer=1
    AND c.portal=1 AND c.request_consent=1 AND c.email_consent=1 AND c.email<>''
    AND EXISTS (SELECT 1 FROM b_portal_links l WHERE l.job_id=j.id AND l.contact_id=c.id AND l.revoked_at IS NULL)
    AND ${currentSignatureRoster('j.client_id','r.id','r.attempt')}
    AND (r.attestation_required=0 OR a.recorded_at IS NOT NULL)
    AND (r.mode='parallel' OR NOT EXISTS (SELECT 1 FROM b_signature_signers prior
      WHERE prior.request_id=r.id AND prior.attempt=r.attempt AND prior.ordinal<s.ordinal AND prior.status<>'signed'))
    AND unixepoch(max(r.reminder_set_at,coalesce(a.recorded_at,r.reminder_set_at),
      coalesce((SELECT max(prior.signed_at) FROM b_signature_signers prior
        WHERE r.mode='sequential' AND prior.request_id=r.id AND prior.attempt=r.attempt AND prior.ordinal<s.ordinal),r.reminder_set_at)),'subsec')
      + r.reminder_hours*3600 <= unixepoch(?,'subsec')
    AND NOT EXISTS (SELECT 1 FROM b_signature_events e WHERE e.id='signature-reminder:'||r.id||':'||r.attempt||':'||s.ordinal)`;

const reminderClaimed='Portal reminder claimed; provider outcome not recorded';

export async function runSignatureReminders(env:Bindings,at:Date) {
  const bindings=runtimeBindings(env),db=bindings.DB,dueAt=at.toISOString();
  const due=await rows(db,`SELECT r.id,r.job_id,r.attempt,r.revision,r.reminder_set_by,s.ordinal,c.id contact_id,c.email,c.language
    ${dueSignatureReminders} ORDER BY r.reminder_set_at,r.id,s.ordinal`,dueAt);
  for(const r of due) {
    const staff=await stmt(db,`SELECT o.id,o.email,o.display_name,CASE WHEN o.role='owner' THEN 'owner' ELSE m.role END role
      FROM oa_operators o LEFT JOIN b_members m ON m.email=o.email AND m.active=1 WHERE o.id=? AND o.status='active'`,r.reminder_set_by)
      .first<{id:string;email:string;display_name:string;role:Role|null}>();
    if(!staff?.role)continue;
    const actor=await accessActor(db,{id:staff.id,email:staff.email,name:staff.display_name,role:staff.role,channel:'person'});
    if(actor.readOnly)continue;
    const deliveryId=`signature-reminder:${r.id}:${r.attempt}:${r.ordinal}`;
    let link;
    try {
      await job(db,actor,r.job_id);
      link=await issueLink(db,actor,r.job_id,bindings.AUTH_ORIGIN,r.contact_id,{replaceExisting:false});
      const [stillDue,release]=guard(db,`EXISTS (SELECT 1 ${dueSignatureReminders} AND r.id=? AND r.revision=? AND c.id=? AND c.email=? AND c.language IS ?)`,
        dueAt,r.id,r.revision,r.contact_id,r.email,r.language);
      const [open,closed]=openSignatureJob(db,r.job_id,actor);
      await atomic(db,actor,[stillDue,open,...link.statements,
        ...signatureEvent(db,r,'reminder',actor.email,reminderClaimed,r.contact_id,dueAt,deliveryId),closed,release]);
    } catch(error) {
      // A changed request or authority, or another scheduler's claim, leaves no mail to send.
      if(!(error instanceof Fault)||![403,404,409].includes(error.status))throw error;
      continue;
    }
    const language=isLanguage(r.language)?r.language:'en';
    const delivery=await sendMail(bindings,deliveryId,r.email,tr(language,'mail.signature.reminder.subject'),
      [tr(language,'mail.signature.reminder.body'),link.url,tr(language,'mail.signature.optional')].join('\n'))
      .catch(()=> 'failed: mail delivery unavailable');
    await stmt(db,'UPDATE b_signature_events SET detail=? WHERE id=? AND detail=?',delivery,deliveryId,reminderClaimed).run();
  }
}
