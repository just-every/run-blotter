import { contactInsert, contactValues, legacyContactValues } from './client-contacts';
import { firmCurrency } from './firm';
// Prospects and the onboarding pipeline (CRM-005, first slice). The principal
// and reviewers track prospects through the firm's ordered stages with lead
// source, requested services, estimated annual fees and owner. Moving to a
// lost stage needs a reason. Winning converts the prospect into exactly one
// client with its contact and starts its onboarding job from a template in the
// same batch; repeating the win returns that client and creates nothing. The
// pipeline report counts conversion, stage age and fees by source and owner.
import { prospectUploads } from './intake';
import { createStatements, eligible } from './jobs';
import { intakeGrantStatements } from './marketing-consent';
import { erasedAddress } from './erasure-scope';
import { fieldDefs, profileFields } from './profiles';
import { atomic, audit, date, digest, email, Fault, guard, human, id, insist, integer, need, now, optional, rows, secret, stmt, text, type Actor, type Data } from './model';

const DAY = 86_400_000;
const lead = (actor: Actor) => need(actor, 'owner', 'reviewer');
const BUILT_IN = [
  { id: 'ps-inquiry', name: 'Inquiry', position: 10, kind: 'open' }, { id: 'ps-consult', name: 'Consult booked', position: 20, kind: 'open' },
  { id: 'ps-proposal', name: 'Proposal sent', position: 30, kind: 'open' }, { id: 'ps-won', name: 'Won', position: 900, kind: 'won' }, { id: 'ps-lost', name: 'Lost', position: 1000, kind: 'lost' },
];
/** The built-in stages and the firm's added open stages, in position order. */
async function stages(db: D1Database): Promise<Data[]> {
  return [...BUILT_IN, ...await rows(db, 'SELECT id,name,position,kind FROM b_prospect_stages')].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
}
const days = (from: string, to: string) => Math.floor((Date.parse(to) - Date.parse(from)) / DAY);

async function prospectRow(db: D1Database, prospectId: string) {
  const p = await stmt(db, 'SELECT * FROM b_prospects WHERE id=?', prospectId).first<Data>();
  insist(p, 'Prospect not found', 404);
  const stage = (await stages(db)).find(s => s.id === p.stage_id)!;
  return { ...p, stage: stage.name, stage_kind: stage.kind } as Data;
}
const event = (db: D1Database, prospectId: string, from: string | null, to: string, note: string, by: string, at: string) =>
  stmt(db, 'INSERT INTO b_prospect_events(id,prospect_id,from_stage,to_stage,note,by_email,at) VALUES(?,?,?,?,?,?,?)', id(), prospectId, from, to, note, by, at);

const consultationOpen = "p.client_id IS NULL AND p.stage_id NOT IN ('ps-won','ps-lost')";
const consultationLinkLive = `${consultationOpen} AND l.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const consultationActor = 'prospect consultation link';
const slotFields = 's.id,s.starts_at,s.ends_at,s.time_zone';
const removeConsultationLink = (db: D1Database, prospectId: string) =>
  stmt(db, 'DELETE FROM b_prospect_consultation_links WHERE prospect_id=?', prospectId);

/** Issue or replace the private link. Its credential is returned only on issue. */
export async function issueConsultationLink(db: D1Database, actor: Actor, prospectId: string) {
  human(actor); lead(actor);
  insist(actor.channel === 'person' && !actor.accessScoped, 'Consultation links require firm-wide staff access', 403);
  const p = await prospectRow(db, prospectId);
  insist(p.stage_kind === 'open', 'Consultation links are for open prospects', 409);
  const token = secret('consult_'), expiresAt = new Date(Date.now() + 90 * DAY).toISOString();
  const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_prospects p WHERE p.id=? AND ${consultationOpen})`, p.id);
  await atomic(db, actor, [check, stmt(db, `INSERT INTO b_prospect_consultation_links(prospect_id,digest,expires_at) VALUES(?,?,?)
    ON CONFLICT(prospect_id) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at`, p.id, await digest(token), expiresAt),
    audit(db, actor, 'consultation.link_issued', p.id), release]);
  return { path: '/consultation/' + token, expiresAt };
}

export async function revokeConsultationLink(db: D1Database, actor: Actor, prospectId: string) {
  human(actor); lead(actor);
  insist(actor.channel === 'person' && !actor.accessScoped, 'Consultation links require firm-wide staff access', 403);
  const [check, release] = guard(db, 'EXISTS(SELECT 1 FROM b_prospect_consultation_links WHERE prospect_id=?)', prospectId);
  await atomic(db, actor, [check, removeConsultationLink(db, prospectId), audit(db, actor, 'consultation.link_revoked', prospectId), release]);
  return { ok: true };
}

async function consultationAccess(db: D1Database, token: string) {
  insist(/^consult_[0-9a-f]{64}$/.test(token), 'This consultation link is unavailable', 404);
  const hash = await digest(token);
  const prospect = await stmt(db, `SELECT p.id,b.slot_id current_slot FROM b_prospect_consultation_links l
    JOIN b_prospects p ON p.id=l.prospect_id LEFT JOIN b_prospect_consultations b ON b.prospect_id=p.id
    WHERE l.digest=? AND ${consultationLinkLive}`, hash).first<Data>();
  insist(prospect, 'This consultation link is unavailable', 404);
  return { prospect, hash };
}

export async function consultationChoices(db: D1Database, token: string) {
  const { prospect } = await consultationAccess(db, token);
  const slots = await rows(db, `SELECT ${slotFields},b.revision FROM b_consultation_slots s
    LEFT JOIN b_prospect_consultations b ON b.slot_id=s.id
    WHERE b.prospect_id=? OR (b.prospect_id IS NULL AND s.withdrawn_at IS NULL AND s.starts_at>?) ORDER BY s.starts_at`,
    prospect.id, now());
  const booked = slots.find(s => s.revision !== null);
  return { booked, available: booked && booked.starts_at <= now() ? [] : slots.filter(s => s.revision === null) };
}

/** Claim or move one booking. D1 checks the link, the displayed booking and
 * both slots in the same batch as the move and its audit. */
export async function bookConsultation(db: D1Database, token: string, body: Data) {
  const { prospect, hash } = await consultationAccess(db, token);
  const slot = text(body.slot, 'Consultation time', 36), revision = integer(body.revision ?? 0, 'Booking version');
  if (prospect.current_slot === slot) return;
  const future = "s.starts_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')";
  const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_prospect_consultation_links l JOIN b_prospects p ON p.id=l.prospect_id
      LEFT JOIN b_prospect_consultations b ON b.prospect_id=p.id LEFT JOIN b_consultation_slots s ON s.id=b.slot_id
      WHERE l.digest=? AND ${consultationLinkLive} AND coalesce(b.revision,0)=? AND (b.slot_id IS NULL OR ${future}))
    AND EXISTS(SELECT 1 FROM b_consultation_slots s WHERE s.id=? AND s.withdrawn_at IS NULL AND ${future})
    AND NOT EXISTS(SELECT 1 FROM b_prospect_consultations WHERE slot_id=?)`, hash, revision, slot, slot);
  const at = now();
  try {
    await db.batch([check,
      stmt(db, `INSERT INTO b_prospect_consultations(prospect_id,slot_id,booked_at,updated_at,revision) VALUES(?,?,?,?,1)
        ON CONFLICT(prospect_id) DO UPDATE SET slot_id=excluded.slot_id,updated_at=excluded.updated_at,revision=b_prospect_consultations.revision+1`, prospect.id, slot, at, at),
      stmt(db, `INSERT INTO b_prospect_events(id,prospect_id,from_stage,to_stage,note,by_email,at)
        SELECT ?,id,stage_id,'ps-consult','Consultation booked',?,? FROM b_prospects WHERE id=? AND stage_id='ps-inquiry'`,
        id(), consultationActor, at, prospect.id),
      stmt(db, "UPDATE b_prospects SET stage_id='ps-consult',stage_since=? WHERE id=? AND stage_id='ps-inquiry'", at, prospect.id),
      stmt(db, "INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,'',?)",
        id(), consultationActor, revision ? 'consultation.moved' : 'consultation.booked', prospect.id, at), release]);
  } catch (error) {
    if (!/constraint|b_guard/i.test(String(error))) throw error;
    const current = await consultationAccess(db, token);
    if (current.prospect.current_slot === slot) return;
    throw new Fault('This time or your booking changed. Choose from the times shown below.', 409);
  }
}

/** The principal adds an open stage at a position. */
export async function addStage(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner');
  const name = text(body.name, 'Stage name', 60), position = integer(body.position, 'Position', 1, 899), stageId = id();
  insist(!(await stages(db)).some(s => s.name.toLowerCase() === name.toLowerCase()), `${name} already exists`, 409);
  await atomic(db, actor, [stmt(db, "INSERT INTO b_prospect_stages(id,name,position,kind,created_by,created_at) VALUES(?,?,?,'open',?,?)", stageId, name, position, actor.email, now()), audit(db, actor, 'pipeline.stage_added', stageId, name)]);
  return { id: stageId, name, position, kind: 'open' };
}

/** A person records a prospect in the first open stage (or a chosen open stage). */
export async function addProspect(db: D1Database, actor: Actor, body: Data) {
  human(actor); lead(actor);
  const owner = email(body.ownerEmail, 'Owner');
  insist(await eligible(db, owner, ['preparer', 'reviewer']), `${owner} is not an active practice member`);
  insist(Array.isArray(body.services) && body.services.length > 0 && body.services.length <= 20, 'Requested services: list between 1 and 20');
  const services = [...new Set((body.services as unknown[]).map((s, n) => text(s, `Service ${n + 1}`, 120)))];
  const wanted = body.stageId ? text(body.stageId, 'Stage') : '', stage = (await stages(db)).find(s => s.kind === 'open' && (!wanted || s.id === wanted));
  insist(stage, 'Choose an open stage', 404);
  const at = now(), prospect = {
    id: id(), name: text(body.name, 'Prospect name', 200), contactName: text(body.contactName, 'Contact name', 200), contactEmail: email(body.contactEmail, 'Contact email'),
    source: text(body.source, 'Lead source', 120), fee: integer(body.estimatedFeeCents, 'Estimated annual fees in cents', 0, 100_000_000),
  };
  insist(body.contacts === undefined || (Array.isArray(body.contacts) && body.contacts.length <= 50), 'Record at most 50 additional contacts');
  const contacts = (body.contacts ?? []).map((c: Data) => contactValues(c));
  insist(new Set([prospect.contactEmail, ...contacts.map((c: Data) => c.email).filter(Boolean)]).size === 1 + contacts.filter((c: Data) => c.email).length, 'Each prospect contact email must be different');
  await atomic(db, actor, [
    stmt(db, 'INSERT INTO b_prospects(id,name,contact_name,contact_email,source,services,fee_cents,owner_email,stage_id,stage_since,created_by,created_at,currency) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      prospect.id, prospect.name, prospect.contactName, prospect.contactEmail, prospect.source, JSON.stringify(services), prospect.fee, owner, stage.id, at, actor.email, at, await firmCurrency(db, body.currency)),
    stmt(db, 'UPDATE b_prospects SET contacts=? WHERE id=?', JSON.stringify(contacts),prospect.id),
    event(db, prospect.id, null, stage.id, 'Added', actor.email, at), audit(db, actor, 'prospect.added', prospect.id, `${prospect.name} from ${prospect.source}`)]);
  return prospectRow(db, prospect.id);
}

/** Moves a prospect to an open or lost stage; lost needs a reason. Winning goes through `winProspect`. */
export async function moveProspect(db: D1Database, actor: Actor, prospectId: string, body: Data) {
  human(actor); lead(actor);
  const p = await prospectRow(db, prospectId);
  insist(p.stage_kind !== 'won', 'A won prospect is a client now', 409);
  const wanted = text(body.stageId, 'Stage'), stage = (await stages(db)).find(s => s.id === wanted);
  insist(stage, 'Stage not found', 404);
  insist(stage.kind !== 'won', 'Use Win to convert the prospect into a client', 409);
  insist(stage.id !== p.stage_id, `Already in ${stage.name}`, 409);
  const reason = stage.kind === 'lost' ? text(body.reason, 'Why it was lost', 500) : null, at = now();
  const [check, release] = guard(db, 'EXISTS(SELECT 1 FROM b_prospects WHERE id=? AND stage_id=?)', p.id, p.stage_id);
  await atomic(db, actor, [check,
    stmt(db, 'UPDATE b_prospects SET stage_id=?,stage_since=?,lost_reason=? WHERE id=? AND stage_id=?', stage.id, at, reason, p.id, p.stage_id),
    ...(stage.kind === 'lost' ? [removeConsultationLink(db, p.id)] : []),
    event(db, p.id, p.stage_id, stage.id, reason ?? optional(body.note, 'Note', 500), actor.email, at), audit(db, actor, 'prospect.moved', p.id, `${p.stage} → ${stage.name}${reason ? `: ${reason}` : ''}`), release]);
  return prospectRow(db, p.id);
}

/**
 * Winning converts the prospect into exactly one client with its contact and starts the onboarding job from the
 * chosen template, in one batch. A repeated win (the same acceptance arriving again) returns that client unchanged.
 */
export async function winProspect(db: D1Database, actor: Actor, prospectId: string, body: Data) {
  human(actor); lead(actor);
  const p = await prospectRow(db, prospectId);
  if (p.client_id) return { repeated: true, clientId: p.client_id, jobId: p.onboarding_job_id, prospect: p };
  insist(p.stage_kind === 'open', 'Reopen a lost prospect before winning it', 409);
  const template = await stmt(db, 'SELECT * FROM b_templates WHERE id=?', text(body.templateId, 'Onboarding template')).first<Data>();
  insist(template, 'Template not found', 404);
  const type = await stmt(db, 'SELECT roles FROM b_work_types WHERE id=?', 'wt-' + template.id).first<Data>();
  insist(!JSON.parse(type?.roles ?? '[]').length, 'Choose an onboarding template whose work needs only a preparer and reviewer');
  const preparer = email(body.preparerEmail, 'Preparer'), reviewer = email(body.reviewerEmail, 'Reviewer');
  insist(await eligible(db, preparer, ['preparer', 'reviewer']), `${preparer} cannot prepare work`);
  insist(await eligible(db, reviewer, ['reviewer']) && reviewer !== preparer, 'The reviewer must be an active reviewer other than the preparer');
  const clientId = id(), jobId = id(), at = now(), won = (await stages(db)).find(s => s.kind === 'won');
  const intakeFiles = await rows(db, 'SELECT * FROM b_prospect_files WHERE prospect_id=? AND erased_at IS NULL AND content_base64 IS NOT NULL', p.id);
  const intakeRequest = id();
  const intakeMoves = intakeFiles.flatMap(f => { const movedId = id(); return [
    stmt(db, `INSERT INTO b_files(id,request_id,job_id,name,mime,size,sha256,content_base64,uploaded_by,channel,uploaded_at) SELECT ?,?,?,name,mime,size,sha256,content_base64,'website','portal',uploaded_at FROM b_prospect_files WHERE id=?`, movedId, intakeRequest, jobId, f.id),
    stmt(db, 'UPDATE b_prospect_files SET content_base64=NULL,job_file_id=? WHERE id=?', movedId, f.id),
    audit(db, actor, 'file.filed_from_intake', movedId, `${f.name}: received through website intake; filed on onboarding`),
  ]; });
  const fields = profileFields(await fieldDefs(db), body.fields);
  const optedIn = JSON.parse(p.answers ?? '{}').marketing as Data | undefined;
  // An address that withdrew before a client erasure gets no carried grant.
  const optIn = optedIn && p.contact_email && !await erasedAddress(db, String(p.contact_email).toLowerCase(), String(optedIn.at)) ? optedIn : undefined;
  const [check, release] = guard(db, 'EXISTS(SELECT 1 FROM b_prospects WHERE id=? AND client_id IS NULL AND stage_id=?)', p.id, p.stage_id);
  await atomic(db, actor, [check,
    stmt(db, "INSERT INTO b_clients(id,name,abn,contact_name,contact_email,source,revision,created_at,fields,tags) VALUES(?,?,'',?,?,'native',?,?,?,'[]')", clientId, p.name, p.contact_name, p.contact_email, id(), at, JSON.stringify(fields)),
    stmt(db, 'UPDATE b_clients SET services=? WHERE id=?', p.services,clientId),
    contactInsert(db,actor,clientId,legacyContactValues(p.contact_name,p.contact_email),'legacy:'+clientId),
    // The intake checkbox grant follows the prospect's own contact to the converted client (MSG-002).
    ...(optIn && p.contact_email ? intakeGrantStatements(db, actor, 'legacy:'+clientId, clientId, String(p.contact_email).toLowerCase(), optIn, p.id) : []),
    ...JSON.parse(p.contacts).map((c: Data) => contactInsert(db,actor,clientId,c)),
    audit(db, actor, 'client.added', clientId, `${p.name} (won prospect)`),
    ...await createStatements(db, actor, template, { id: jobId, clientId, periodStart: date(body.periodStart, 'Onboarding period start'), dueDate: date(body.dueDate, 'Onboarding due date'),
      dueNote: text(body.dueNote, 'Where the onboarding due date comes from', 300), preparer, reviewer }),

    ...(intakeFiles.length ? [stmt(db, `INSERT INTO b_requests(id,job_id,ordinal,label,status,note,updated_by,updated_at) SELECT ?,?,coalesce(MAX(ordinal),0)+1,'Website intake attachments','received','',?,? FROM b_requests WHERE job_id=?`, intakeRequest, jobId, actor.email, at, jobId), ...intakeMoves] : []),
    stmt(db, 'UPDATE b_prospects SET stage_id=?,stage_since=?,lost_reason=NULL,client_id=?,onboarding_job_id=? WHERE id=?', won!.id, at, clientId, jobId, p.id),
    removeConsultationLink(db, p.id),
    event(db, p.id, p.stage_id, won!.id, 'Won', actor.email, at), audit(db, actor, 'prospect.won', p.id, `${p.name} became a client`), release]);
  return { repeated: false, clientId, jobId, prospect: await prospectRow(db, p.id) };
}

/** Prospects with their stage age, the stages, and the pipeline report as of today (UTC days, rounded down). */
export async function pipeline(db: D1Database, actor: Actor) {
  lead(actor);
  const [all, prospects, uploads, bookings, links] = await Promise.all([stages(db), rows(db, 'SELECT * FROM b_prospects ORDER BY stage_since'), prospectUploads(db),
    rows(db, `SELECT b.prospect_id,${slotFields} FROM b_prospect_consultations b JOIN b_consultation_slots s ON s.id=b.slot_id`),
    rows(db, 'SELECT prospect_id,expires_at FROM b_prospect_consultation_links WHERE expires_at>?', now())]);
  const booked = new Map(bookings.map(b => [b.prospect_id, b])), expires = new Map(links.map(l => [l.prospect_id, l.expires_at]));
  const order = new Map(all.map((s, n) => [s.id, n])), today = now();
  const list: Data[] = prospects.map(p => { const s = all.find(x => x.id === p.stage_id)!; return { ...p, stage: s.name, stage_kind: s.kind, services: JSON.parse(p.services), contacts: JSON.parse(p.contacts), answers: JSON.parse(p.answers), files: uploads.filter(f => f.prospect_id === p.id), stageAgeDays: days(p.stage_since, today), consultation: booked.get(p.id) ?? null, consultationLinkExpiresAt: expires.get(p.id) ?? null } as Data; })
    .sort((a, b) => order.get(a.stage_id)! - order.get(b.stage_id)!);
  const group = (key: 'source' | 'owner_email') => [...new Set(list.map(p => JSON.stringify([p[key], p.currency])))].sort().map(pair => {
    const [value, currency] = JSON.parse(pair);
    const mine = list.filter(p => p[key] === value && p.currency === currency), count = (kind: string) => mine.filter(p => p.stage_kind === kind);
    const won = count('won'), lost = count('lost'), open = count('open'), fees = (l: Data[]) => l.reduce((n, p) => n + Number(p.fee_cents), 0);
    return { [key === 'source' ? 'source' : 'owner']: value, currency, prospects: mine.length, open: open.length, won: won.length, lost: lost.length,
      conversionPercent: won.length + lost.length ? Math.round(won.length * 100 / (won.length + lost.length)) : null, openFeeCents: fees(open), wonFeeCents: fees(won), lostFeeCents: fees(lost) };
  });
  return {
    stages: all, prospects: list,
    report: {
      bySource: group('source'), byOwner: group('owner_email'),
      stageAge: all.filter(s => s.kind === 'open').map(s => { const here = list.filter(p => p.stage_id === s.id); return { stage: s.name, open: here.length, averageDays: here.length ? Math.floor(here.reduce((n, p) => n + p.stageAgeDays, 0) / here.length) : null, oldestDays: here.length ? Math.max(...here.map(p => p.stageAgeDays)) : null }; }),
    },
  };
}
