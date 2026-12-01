import { contactRequestSql } from './organizers-requests';
// Client progress, secure messages and to-dos (PORTAL-003). The client link
// shows the engagement's milestones, next action, outstanding requests and
// review/completion progress, the job's portal messages and the to-dos staff
// set for the client. A client question is owned by the job's preparer when it
// is asked and alerts them. Staff can hand it off, snooze it or mark its triage
// done. The question stays open for the client until staff answer. Staff may
// compose a message from a template (MSG-001): previewed for the chosen contact,
// refused while a placeholder is unresolved, and sent with that version's files,
// which the client downloads from the link. Completing
// a to-do records the client's response, alerts the person who set it and
// completes nothing else. Internal discussions, internal tasks and other jobs
// never reach the link. Staff messages are shown on the link only: no email is
// sent for them.
import { tr, type Key, type Language } from '../i18n/catalog';
import { contactGuard } from './client-recipients';
import type { Bindings } from '../auth.server';
import { runtimeBindings } from '../auth.server';
import { decodeFile, portalJob } from './documents';
import { flowSteps } from './flow';
import { notify } from './notifications';
import { clientStatus } from './statuses';
import { engagementOnly, localize, render, templateFiles, translationWarning, usable, valuesFor } from './messages';
import { recipientFor } from './client-recipients';
import { clientGrantSql } from './access-sql';
import { firmSettings, localClock } from './firm';
import { atomic, audit, date, email, guard, human, id, insist, need, now, optional, readableJob, rows, stmt, text, visibleJobParams, visibleJobSql, type Actor, type Data, digest } from './model';
import { transactionStatementExists } from './transaction-source';

const CLIENT = 'client (portal link)';
const MAX_OPEN_QUESTIONS = 20;
const short = (body: string) => body.length > 120 ? body.slice(0, 119) + '…' : body;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What the client sees of the engagement's progress; staff see the same view on the job. */
export async function clientProgress(db: D1Database, j: Data,contactId?:string,language:Language='en') {
  const T=(key:Key,vars:Record<string,string|number>={})=>tr(language,key,vars);
  const [requests, steps, todos] = await Promise.all([
    contactId ? rows(db,`SELECT r.status FROM b_requests r WHERE r.job_id=? AND ${contactRequestSql()}`,j.id,contactId) : rows(db,'SELECT status FROM b_requests WHERE job_id=? AND organizer_active=1',j.id),
    flowSteps(db, j),
    rows(db, `SELECT
      (SELECT COUNT(*) FROM b_portal_items WHERE job_id=? AND kind='todo' AND status='open') +
      (SELECT COUNT(*) FROM b_transaction_rounds r JOIN b_transaction_questions q ON q.id=r.question_id
       WHERE q.job_id=? AND q.status='waiting' AND r.answered_at IS NULL AND (? IS NULL OR r.contact_id=?)
       AND ${transactionStatementExists(true)}) n`,
      j.id, j.id, contactId ?? null, contactId ?? null),
  ]);
  const applicable = steps.filter(s => s.state !== 'not_applicable'), done = applicable.filter(s => s.state === 'done').length;
  const outstanding = requests.filter(r => r.status === 'requested').length, accepted = requests.filter(r => r.status === 'accepted').length;
  const openTodos = Number(todos[0].n);
  const stage = j.status === 'signed_off' ? 'completed' : j.status === 'review' ? 'in_review' : outstanding ? 'collecting' : 'preparing';
  const yours = [outstanding ? T('progress.upload', { n: outstanding, document: T(outstanding === 1 ? 'progress.document.one' : 'progress.document.other') }) : '', openTodos ? T('progress.todo', { n: openTodos, todo: T(openTodos === 1 ? 'progress.todo.one' : 'progress.todo.other') }) : ''].filter(Boolean);
  return {
    stage, status: await clientStatus(db, j, language),
    nextAction: yours.length ? T('progress.please', { actions: yours.join(T('progress.and')) }) : T(`progress.nothing.${stage === 'completed' ? 'completed' : stage === 'in_review' ? 'in_review' : 'preparing'}` as Key),
    milestones: [
      { key: 'documents', label: T('progress.m.documents'), done: requests.length > 0 && accepted === requests.length, detail: T('progress.d.documents', { received: requests.length - outstanding, total: requests.length, accepted }) },
      { key: 'preparation', label: T('progress.m.preparation'), done: j.status !== 'open', detail: T('progress.d.preparation', { done, total: applicable.length }) },
      { key: 'review', label: T('progress.m.review'), done: j.status === 'signed_off', detail: j.status === 'review' ? T('progress.d.inReview') : j.status === 'signed_off' ? T('progress.d.reviewed') : T('progress.d.notStarted') },
      { key: 'completed', label: T('progress.m.completed'), done: j.status === 'signed_off', detail: j.status === 'signed_off' ? T('progress.d.signedOff') : T('progress.d.notYet') },
    ],
  };
}

/** The job's portal items, as the client sees them (no staff emails) or as staff see them. */
async function items(db: D1Database, jobId: string, staff: boolean, contactId?: string) {
  const all = await rows(db, `SELECT * FROM b_portal_items WHERE job_id=? AND
    (?=1 OR recipient_contact_id IS NULL OR recipient_contact_id=?) ORDER BY created_at,id`, jobId, Number(staff), contactId ?? null);
  const shown = (i: Data) => staff ? i : { id: i.id, kind: i.kind, replyTo: i.reply_to, body: i.body, from: i.author === 'client' ? 'you' : 'your accountant', status: i.status, dueDate: i.due_date, response: i.response, closedAt: i.closed_at, createdAt: i.created_at,
    ...(i.subject ? { subject: i.subject } : {}), files: JSON.parse(i.attachments).map((f: Data) => ({ ordinal: f.ordinal, name: f.name, mime: f.mime, size: f.size })) };
  return { messages: all.filter(i => i.kind !== 'todo').map(shown), todos: all.filter(i => i.kind === 'todo').map(shown) };
}

export async function portalItems(db: D1Database, j: Data, contactId: string, language: Language = 'en') {
  const [progress, conversation, transactionQuestions] = await Promise.all([
    clientProgress(db, j, contactId, language), items(db, j.id, false, contactId),
    rows(db, `SELECT r.id,r.ordinal,r.prompt,r.answer,r.answered_at,r.receipt_name,
      q.line_ref,q.posted_on,q.description,q.amount_cents,q.currency
      FROM b_transaction_rounds r JOIN b_transaction_questions q ON q.id=r.question_id
      WHERE q.job_id=? AND r.contact_id=? AND q.erased_at IS NULL AND q.status IN ('waiting','resolved')
      AND ${transactionStatementExists(true)} ORDER BY q.prepared_at,q.id,r.ordinal`, j.id, contactId),
  ]);
  return { progress, ...conversation, transactionQuestions };
}
export async function staffPortal(db: D1Database, j: Data) { return { progress: await clientProgress(db, j), ...await items(db, j.id, true) }; }

const linkGuard = (db: D1Database, linkId: string) => guard(db, "EXISTS(SELECT 1 FROM b_portal_links l JOIN b_jobs j ON j.id=l.job_id WHERE l.id=? AND l.revoked_at IS NULL AND l.expires_at>? AND j.status<>'signed_off' AND EXISTS(SELECT 1 FROM b_client_contacts c JOIN b_clients e ON e.id=c.client_id WHERE c.id=l.contact_id AND c.client_id=j.client_id AND c.authorized=1 AND c.active=1 AND c.portal=1 AND c.request_consent=1 AND e.lifecycle='active'))", linkId, now());
const clientAudit = (db: D1Database, action: string, objectId: string, detail: string) =>
  stmt(db, 'INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,?,?)', id(), CLIENT, action, objectId, detail, now());
async function clientWrite(db: D1Database, statements: D1PreparedStatement[]) {
  try { await db.batch(statements); } catch (error) {
    if (/b_guard|constraint|immutable/i.test(String(error))) insist(false, 'This link changed. Refresh and try again.', 409);
    throw error;
  }
}

/** The client asks a secure question on the engagement; the job's preparer owns it and is alerted. */
export async function clientQuestion(env: Bindings, token: string, body: Data) {
  const db = runtimeBindings(env).DB, { link, job: j } = await portalJob(db, token);
  const question = text(body.body, 'Your question', 2000);
  const open = await stmt(db, "SELECT COUNT(*) n FROM b_portal_items WHERE job_id=? AND kind='question' AND status='open'", j.id).first<Data>();
  insist(Number(open!.n) < MAX_OPEN_QUESTIONS, 'Your accountant has not answered your earlier questions yet. Please wait for a reply.', 429);
  const itemId = id(), [check, release] = linkGuard(db, link.id);
  await clientWrite(db, [check,
    stmt(db, "INSERT INTO b_portal_items(id,job_id,kind,body,author,owner_email,status,created_at) VALUES(?,?,'question',?,'client',?,'open',?)", itemId, j.id, question, j.preparer_email, now()),
    release, clientAudit(db, 'portal.question', itemId, short(question))]);
  await notify(env, [j.preparer_email], { kind: 'client_question', jobId: j.id, summary: `${j.client_name} asked about ${j.title} ${j.period_label}: ${short(question)}` });
  return { id: itemId, status: 'open' };
}

/** The client completes one to-do with an optional response; the person who set it is alerted. */
export async function completeTodo(env: Bindings, token: string, todoId: string, body: Data) {
  const db = runtimeBindings(env).DB, { link, job: j } = await portalJob(db, token);
  const todo = await stmt(db, "SELECT * FROM b_portal_items WHERE id=? AND job_id=? AND kind='todo'", todoId, j.id).first<Data>();
  insist(todo, 'To-do not found', 404);
  insist(todo.status === 'open', 'This to-do is already complete', 409);
  const response = optional(body.response, 'Your response', 2000), [check, release] = linkGuard(db, link.id);
  await clientWrite(db, [check,
    stmt(db, "UPDATE b_portal_items SET status='done',response=?,closed_at=? WHERE id=? AND status='open'", response || null, now(), todo.id),
    release, clientAudit(db, 'portal.todo_done', todo.id, short(response ? `${todo.body}: ${response}` : todo.body))]);
  await notify(env, [todo.owner_email], { kind: 'client_todo_done', jobId: j.id, summary: `${j.client_name} completed “${short(todo.body)}” on ${j.title} ${j.period_label}` });
  return { id: todo.id, status: 'done' };
}

/** A transaction reply and its receipt commit together, for the addressed contact and round. */
export async function answerTransactionQuestion(env: Bindings, token: string, roundId: string, body: Data) {
  const db = runtimeBindings(env).DB, { link, job: j, contact } = await portalJob(db, token);
  const sql = `SELECT r.answered_at FROM b_transaction_rounds r JOIN b_transaction_questions q ON q.id=r.question_id
    WHERE r.id=? AND q.job_id=? AND r.contact_id=? AND q.erased_at IS NULL AND q.status IN ('waiting','resolved')
    AND ${transactionStatementExists(true)}`;
  const args = [roundId, j.id, contact.id];
  const round = await stmt(db, sql, ...args).first<Data>();
  insist(round, 'Transaction question not found', 404);
  insist(!round.answered_at, 'This transaction question already has a reply', 409);
  const answer = text(body.answer, 'Your answer', 2000);
  insist(body.receipt && typeof body.receipt === 'object' && !Array.isArray(body.receipt), 'Attach a receipt');
  const receipt = decodeFile(body.receipt);
  const sha256 = await digest(receipt.bytes);
  const [check, release] = linkGuard(db, link.id);
  await clientWrite(db, [check,
    ...contactGuard(db, j.client_id, contact.id, 'request', contact.revision),
    ...guard(db, `EXISTS(${sql} AND r.answered_at IS NULL AND q.status='waiting')`, ...args),
    stmt(db, `UPDATE b_transaction_rounds SET answer=?,answered_at=?,receipt_name=?,receipt_mime=?,receipt_size=?,receipt_sha256=?,receipt_base64=? WHERE id=?`,
      answer, now(), receipt.name, receipt.mime, receipt.bytes.length, sha256, receipt.encoded, roundId),
    release, clientAudit(db, 'transaction.answered', j.id, `round ${roundId}; contact ${contact.id}`),
  ]);
  await notify(env, [j.reviewer_email], { kind: 'client_todo_done', jobId: j.id,
    summary: `${j.client_name} sent transaction evidence for ${j.title} ${j.period_label}` });
  return { id: roundId, status: 'answered' };
}

async function staffJob(db: D1Database, actor: Actor, jobId: string) {
  human(actor);
  const j = await readableJob(db, actor, jobId);
  insist(j.access === 'full', 'Only the job’s people can write to the client', 403);
  insist(j.status !== 'signed_off', 'This job is signed off; its client link is closed', 409);
  return j;
}

const triagePeople = `SELECT m.email,m.name,m.role FROM b_members m WHERE m.active=1
  AND NOT EXISTS(SELECT 1 FROM b_access_members am WHERE am.email=m.email AND am.read_only=1)
  UNION SELECT email,display_name,'owner' FROM oa_operators WHERE role='owner' AND status='active'`;
const recipientAccess = (preparer = 'b_jobs.preparer_email') => `(person.role IN ('owner','reviewer') OR ${preparer}=person.email)
  AND ${clientGrantSql('b_jobs.client_id', 'person.email', "person.role='owner'")}`;
export const questionAssigneeSql = (preparer?: string) =>
  `EXISTS(SELECT 1 FROM (${triagePeople}) person WHERE person.email=? AND ${recipientAccess(preparer)})`;
const activeTriageJob = "b_jobs.status<>'signed_off' AND c.lifecycle='active' AND c.merged_into IS NULL";

/** A question remains in its owner's queue while snoozed, but leaves the ready list until its due instant. */
export async function questionQueue(db: D1Database, actor: Actor) {
  human(actor); need(actor, 'owner', 'reviewer', 'preparer');
  const at = now();
  const questions = await rows(db, `SELECT p.id,p.job_id,p.body,p.created_at,p.snoozed_until,p.handoff_note,
      c.name client_name,b_jobs.title,b_jobs.period_label,
      (SELECT json_group_array(json_object('email',person.email,'name',person.name) ORDER BY person.name,person.email)
        FROM (${triagePeople}) person WHERE person.email<>p.owner_email AND ${recipientAccess()}) recipients
    FROM b_portal_items p JOIN b_jobs ON b_jobs.id=p.job_id JOIN b_clients c ON c.id=b_jobs.client_id
    WHERE p.owner_email=? AND p.kind='question' AND p.status='open' AND p.triage_done_at IS NULL
      AND ${activeTriageJob} AND ${visibleJobSql} ORDER BY p.created_at,p.id`, actor.email, ...visibleJobParams(actor));
  const ready: Data[] = [], snoozed: Data[] = [];
  for (const q of questions) {
    const waiting = q.snoozed_until && q.snoozed_until > at;
    (waiting ? snoozed : ready).push({ ...q, snoozed_until: waiting ? q.snoozed_until : null, recipients: JSON.parse(q.recipients) });
  }
  snoozed.sort((a, b) => a.snoozed_until.localeCompare(b.snoozed_until));
  return { at, ready, snoozed };
}

type TriageAction = { kind: 'handoff'; owner: string; note: string | null } | { kind: 'snooze'; until: string } | { kind: 'done' };

/** Accept an explicit UTC instant or a minute on the firm's clock. Reject skipped and repeated local times. */
async function snoozeInstant(db: D1Database, value: unknown) {
  const input = text(value, 'Snooze until', 24);
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input)) {
    const at = new Date(input);
    insist(Number.isFinite(+at) && at.toISOString() === input, 'Enter a valid date and time');
    return input;
  }
  insist(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(input), 'Enter a valid date and time');
  const wall = Date.parse(input + 'Z');
  insist(Number.isFinite(wall) && new Date(wall).toISOString().slice(0, 16) === input, 'Enter a valid date and time');
  const firm = await firmSettings(db);
  const local = (at: number) => {
    const { localDate, localTime } = localClock(firm, new Date(at));
    return `${localDate}T${localTime}`;
  };
  const day = 86_400_000;
  const candidates = [...new Set([wall - day, wall, wall + day].map(at => wall + at - Date.parse(local(at) + 'Z')))]
    .filter(at => local(at) === input);
  insist(candidates.length === 1, 'Choose an unambiguous time in the firm’s time zone');
  return new Date(candidates[0]).toISOString();
}

export async function triageQuestion(db: D1Database, actor: Actor, jobId: string, itemId: string, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer', 'preparer');
  const kind = body.action;
  insist(kind === 'handoff' || kind === 'snooze' || kind === 'done', 'Choose handoff, snooze or done');
  const action: TriageAction = kind === 'handoff'
    ? { kind, owner: email(body.owner, 'New owner'), note: text(body.note, 'Handoff note', 1000) }
    : kind === 'snooze' ? { kind, until: await snoozeInstant(db, body.until) } : { kind };
  return changeQuestionTriage(db, actor, jobId, itemId, action);
}

/** The history reassignment door shares the same recipient and write checks. */
export async function changeQuestionTriage(db: D1Database, actor: Actor, jobId: string, itemId: string, action: TriageAction) {
  human(actor); need(actor, 'owner', 'reviewer', 'preparer');
  insist(!actor.readOnly, 'Read-only staff cannot change practice records', 403);
  await staffJob(db, actor, jobId);
  const q = await stmt(db, "SELECT * FROM b_portal_items WHERE id=? AND job_id=? AND kind='question'", itemId, jobId).first<Data>();
  insist(q, 'Question not found', 404);
  insist(q.status === 'open', 'This question is answered', 409);
  const handoff = action.kind === 'handoff' ? action : null;
  const fromHistory = handoff?.note === null;
  insist(!q.triage_done_at || fromHistory, 'Triage for this question is already done', 409);
  insist(actor.email === q.owner_email || actor.role !== 'preparer', 'Only the owner or a practice lead can triage this question', 403);
  const at = now();
  const recipient = questionAssigneeSql();
  if (handoff) {
    insist(handoff.owner !== q.owner_email, 'This person already owns the question', 409);
    insist(await stmt(db, `SELECT 1 FROM b_jobs WHERE id=? AND ${recipient}`, jobId, handoff.owner).first(),
      'Choose an active colleague who can work on this job', 409);
  }
  if (action.kind === 'snooze') insist(action.until > at, 'Choose a future time');
  const owner = handoff?.owner ?? q.owner_email, snoozedUntil = action.kind === 'snooze' ? action.until : null;
  const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_portal_items p JOIN b_jobs ON b_jobs.id=p.job_id
    JOIN b_clients c ON c.id=b_jobs.client_id WHERE p.id=? AND p.job_id=? AND p.kind='question'
    AND p.status='open' AND p.triage_done_at IS ? AND p.owner_email=? AND p.snoozed_until IS ? AND p.handoff_note IS ?
    AND ${activeTriageJob} AND ${visibleJobSql} ${handoff ? `AND ${recipient}` : ''})`,
    itemId, jobId, q.triage_done_at, q.owner_email, q.snoozed_until, q.handoff_note, ...visibleJobParams(actor), ...(handoff ? [handoff.owner] : []));
  const detail = handoff ? `From ${q.owner_email} to ${owner}` : snoozedUntil ? `Until ${snoozedUntil}` : '';
  await atomic(db, actor, [check,
    stmt(db, 'UPDATE b_portal_items SET owner_email=?,snoozed_until=?,triage_done_at=?,handoff_note=? WHERE id=?',
      owner, snoozedUntil, action.kind === 'done' ? at : null, handoff?.note ?? q.handoff_note, q.id),
    audit(db, actor, `portal.question_${action.kind}`, q.id, detail), release]);
  return { id: q.id, owner, snoozedUntil, status: action.kind === 'done' ? 'done' : 'open' };
}

/** In a portal message the placeholder names the page the client is already reading; no new link is created. */
const THIS_PAGE = 'this secure page';

/** A message template rendered for one contact of this job: the template's current version, or the sender's edited text. */
async function composed(db: D1Database, actor: Actor, j: Data, body: Data) {
  const contact = await recipientFor(db, j.client_id, 'request', optional(body.contactId, 'Contact', 100) || undefined);
  const outstanding = (await rows(db, "SELECT label FROM b_requests WHERE job_id=? AND status='requested' ORDER BY ordinal", j.id)).map(r => r.label as string);
  return renderPortalTemplate(db, actor, j, contact, outstanding, body);
}

export async function renderPortalTemplate(db: D1Database, actor: Actor, j: Data, contact: Data, outstanding: string[], body: Data, requireOutstanding = false) {
  const t = await usable(db, actor, text(body.templateId, 'Template'));
  engagementOnly(t);
  const client = await stmt(db, 'SELECT * FROM b_clients WHERE id=?', j.client_id).first<Data>();
  client!.contact_email = contact.email; client!.contact_name = contact.name;
  const language: Language = contact.language ?? 'en', localized = await localize(db, t, language), edited = body.subject !== undefined || body.body !== undefined;
  const subject = body.subject !== undefined ? text(body.subject, 'Subject', 200) : localized.subject, message = body.body !== undefined ? text(body.body, 'Message', 10_000) : localized.body;
  if (requireOutstanding) insist(/\{\{\s*outstanding_requests\s*\}\}/.test(message), 'The reminder template body must include {{outstanding_requests}}', 409);
  const rendered = render(subject, message, await valuesFor(db, actor, j, client!, outstanding, THIS_PAGE), body.values);
  // The version's files go with the message even when its text was edited.
  return { to: contact.email, ...rendered, templateId: t.id as string, version: t.version as number, attachments: t.attachments as Data[], edited, language, translated: localized.translated && !edited, warnings: localized.missing && !edited ? [translationWarning(t, language)] : [] };
}

export function validatePortalTemplate(template: Awaited<ReturnType<typeof renderPortalTemplate>>) {
  insist(!template.missing.length, `Fill in or remove before sending: ${template.missing.map(m => m.label).join(', ')}`, 409);
  insist(template.body.length > 0 && template.body.length <= 2000, `A portal message needs 1–2000 characters; this renders to ${template.body.length}. Edit the template text`, 400);
}

export async function portalTemplateFiles(db: D1Database, template: Awaited<ReturnType<typeof renderPortalTemplate>>) {
  validatePortalTemplate(template);
  return (await templateFiles(db, template.templateId, template.version)).map(f => ({ ordinal: f.ordinal, name: f.name, mime: f.mime, size: f.size, sha256: f.sha256 }));
}

export function portalMessageStatement(db: D1Database, itemId: string, jobId: string, author: string, message: string,
  { replyTo = null, subject = null, templateId = null, version = null, edited = false, files = [], contactId = null }:
  { replyTo?: string | null; subject?: string | null; templateId?: string | null; version?: number | null; edited?: boolean; files?: Data[]; contactId?: string | null }) {
  return stmt(db, `INSERT INTO b_portal_items(id,job_id,kind,reply_to,body,author,status,created_at,subject,template_id,template_version,template_edited,attachments,recipient_contact_id)
    VALUES(?,?,'message',?,?,?,'sent',?,?,?,?,?,?,?)`, itemId, jobId, replyTo, message, author, now(), subject, templateId, version, Number(edited), JSON.stringify(files), contactId);
}

/** Render a portal message without sending it. */
export async function previewPortalMessage(env: Bindings, actor: Actor, jobId: string, body: Data) {
  const db = runtimeBindings(env).DB, j = await staffJob(db, actor, jobId);
  const { templateId, version, edited, ...preview } = await composed(db, actor, j, body);
  return { ...preview, templateId, version };
}

/** Staff write to the client on the link; answering a question closes only that question. */
export async function staffMessage(env: Bindings, actor: Actor, jobId: string, body: Data) {
  const db = runtimeBindings(env).DB, j = await staffJob(db, actor, jobId);
  const replyTo = optional(body.replyTo, 'Question', 100) || null;
  let message: string, subject: string | null = null, template: Awaited<ReturnType<typeof composed>> | null = null, files: Data[] = [];
  if (body.templateId) {
    template = await composed(db, actor, j, body);
    message = template.body; subject = template.subject;
    files = await portalTemplateFiles(db, template);
  } else message = text(body.body, 'Message', 2000);
  const statements: D1PreparedStatement[] = [];
  if (replyTo) {
    const q = await stmt(db, "SELECT * FROM b_portal_items WHERE id=? AND job_id=? AND kind='question'", replyTo, j.id).first<Data>();
    insist(q, 'Question not found', 404);
    insist(q.status === 'open', 'This question is already answered', 409);
    const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_portal_items p JOIN b_jobs ON b_jobs.id=p.job_id
      JOIN b_clients c ON c.id=b_jobs.client_id WHERE p.id=? AND p.status='open' AND ${activeTriageJob} AND ${visibleJobSql})`,
      q.id, ...visibleJobParams(actor));
    statements.push(check, stmt(db, "UPDATE b_portal_items SET status='answered',closed_at=?,snoozed_until=NULL WHERE id=?", now(), q.id),
      audit(db, actor, 'portal.answered', q.id, short(message)), release);
  }
  const itemId = id();
  await atomic(db, actor, [
    portalMessageStatement(db, itemId, j.id, actor.email, message, { replyTo, subject, templateId: template?.templateId, version: template?.version, edited: template?.edited, files }),
    ...statements, audit(db, actor, 'portal.message', itemId, short(message))]);
  return staffPortal(db, j);
}

/** The client downloads a file that came with a message; the bytes must still be the ones recorded. */
export async function portalMessageFile(db: D1Database, token: string, itemId: string, ordinal: string) {
  const { contact, job: j } = await portalJob(db, token);
  const item = await stmt(db, `SELECT * FROM b_portal_items WHERE id=? AND job_id=? AND kind='message' AND template_id IS NOT NULL
    AND (recipient_contact_id IS NULL OR recipient_contact_id=?)`, itemId, j.id, contact.id).first<Data>();
  const recorded = item && (JSON.parse(item.attachments) as Data[]).find(f => String(f.ordinal) === ordinal);
  const file = recorded && await stmt(db, 'SELECT name,mime,sha256,content_base64 FROM b_msg_template_files WHERE template_id=? AND version=? AND ordinal=?', item.template_id, item.template_version, recorded.ordinal).first<Data>();
  insist(file && file.sha256 === recorded.sha256, 'File not found', 404);
  await stmt(db, 'INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,?,?)', id(), CLIENT, 'portal.message_file', item.id, `${file.name} ${file.sha256}`, now()).run();
  const safeTypes = ['application/pdf', 'image/png', 'image/jpeg', 'text/csv', 'text/plain'];
  return new Response(Uint8Array.from(atob(file.content_base64), c => c.charCodeAt(0)), { headers: {
    'content-type': safeTypes.includes(file.mime) ? file.mime : 'application/octet-stream',
    'content-disposition': `attachment; filename="${String(file.name).replace(/[^A-Za-z0-9._ -]/g, '_')}"`,
    'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  } });
}

/** Staff set a to-do for the client; they own it until the client completes it. */
export async function staffTodo(env: Bindings, actor: Actor, jobId: string, body: Data) {
  const db = runtimeBindings(env).DB, j = await staffJob(db, actor, jobId);
  const todo = text(body.body, 'To-do', 2000), due = body.dueDate ? date(body.dueDate, 'Due date') : null, itemId = id();
  await atomic(db, actor, [
    stmt(db, "INSERT INTO b_portal_items(id,job_id,kind,body,author,owner_email,due_date,status,created_at) VALUES(?,?,'todo',?,?,?,?,'open',?)", itemId, j.id, todo, actor.email, actor.email, due, now()),
    audit(db, actor, 'portal.todo_set', itemId, short(todo))]);
  return staffPortal(db, j);
}
