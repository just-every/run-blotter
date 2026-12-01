// FOLLOWUP-001: a principal-approved portal sequence for one job and contact.
import { clientGrantSql } from './access-sql';
import { contactGuard, recipientFor } from './client-recipients';
import { engagementOnly, usable } from './messages';
import { atomic, audit, Fault, guard, id, insist, integer, job, now, rows, stmt, text, type Actor, type Data } from './model';
import { noticeStatement } from './notifications';
import { contactRequestSql } from './organizers-requests';
import { portalMessageStatement, portalTemplateFiles, renderPortalTemplate, validatePortalTemplate } from './portal-items';

const MAX_STEPS = 5;
const HOUR = 3_600_000;
const KEY = 'document-followup:';
export const finishedFollowupSql = `a.event_key LIKE '${KEY}%' AND
  (a.status IN ('stopped','blocked') OR a.event_key='${KEY}'||(r.budget+1))`;
const openLink = 'EXISTS(SELECT 1 FROM b_portal_links WHERE job_id=? AND contact_id=? AND revoked_at IS NULL AND expires_at>?)';
const requestSnapshot = `SELECT json_group_array(json_array(id,label)) FROM (
  SELECT r.id,r.label FROM b_requests r WHERE r.job_id=? AND r.status='requested' AND ${contactRequestSql()} ORDER BY r.ordinal,r.id
)`;
const reviewerOwner = "EXISTS(SELECT 1 FROM oa_operators WHERE email=j.reviewer_email AND role='owner' AND status='active')";
const reviewerAccess = `(${reviewerOwner} OR EXISTS(SELECT 1 FROM b_members WHERE email=j.reviewer_email AND role='reviewer' AND active=1))
  AND ${clientGrantSql('j.client_id', 'j.reviewer_email', reviewerOwner)}`;

async function missingDocuments(db: D1Database, jobId: string, contactId: string) {
  const snapshot = (await stmt(db, `SELECT (${requestSnapshot}) AS documents`, jobId, contactId).first<string>('documents'))!;
  return { snapshot, labels: (JSON.parse(snapshot) as [string, string][]).map(([, label]) => label) };
}

export async function followupDefinition(db: D1Database, actor: Actor, action: Data, trigger: Data, clientIds: string[]) {
  insist(trigger.kind === 'due', 'Choose a recorded start time for document reminders');
  insist(clientIds.length === 1, 'Choose the one client whose job needs reminders');
  const j = await job(db, actor, text(action.jobId, 'Job', 100));
  insist(j.client_id === clientIds[0] && j.status === 'open', 'Choose an open job for the selected client', 409);
  const contact = await recipientFor(db, j.client_id, 'request', text(action.contactId, 'Portal contact', 100));
  const intervalHours = integer(action.intervalHours, 'Hours between reminders', 1, 720);
  insist(Array.isArray(action.templateIds) && action.templateIds.length >= 1 && action.templateIds.length <= MAX_STEPS, 'Choose 1–5 reminder steps');
  const templateIds = action.templateIds.map((value: unknown) => text(value, 'Message template', 100)) as string[];
  for (const templateId of new Set(templateIds)) engagementOnly(await usable(db, actor, templateId));
  return { kind: 'document_followup', jobId: j.id as string, contactId: contact.id as string, intervalHours, templateIds };
}

export async function previewFollowup(db: D1Database, actor: Actor, action: Data) {
  const j = await job(db, actor, action.jobId);
  const contact = await recipientFor(db, j.client_id, 'request', action.contactId);
  const { labels } = await missingDocuments(db, j.id, contact.id);
  const hasLink = await stmt(db, `SELECT ${openLink} live`, j.id, contact.id, now()).first<number>('live');
  return Promise.all((action.templateIds as string[]).map(async (templateId, index) => {
    const step = { jobId: j.id, step: index + 1 };
    try {
      insist(hasLink, 'Send this contact a secure upload link before the sequence starts', 409);
      insist(labels.length, 'No documents are outstanding for this contact', 409);
      const message = await renderPortalTemplate(db, actor, j, contact, labels, { templateId }, true);
      validatePortalTemplate(message);
      return { ...step, ...message };
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return { ...step, error: error.message };
    }
  }));
}

export async function runDueDocumentFollowups(db: D1Database, at: Date) {
  // Waiting sequences must never occupy the native automation runner's slots
  // or push a later-created, due sequence behind a long response window.
  const due = await rows(db, `SELECT r.*,o.email principal_email,o.display_name principal_name
    FROM b_automation_rules r JOIN oa_operators o ON o.id=r.principal_id AND o.email=r.approved_by
    JOIN b_jobs j ON j.id=json_extract(r.definition,'$.action.jobId') AND j.client_id=json_extract(r.definition,'$.clientIds[0]')
    JOIN b_clients c ON c.id=j.client_id AND c.lifecycle='active' AND c.merged_into IS NULL
    WHERE r.status='active' AND o.status='active' AND o.role='owner' AND json_extract(r.definition,'$.action.kind')='document_followup'
      AND NOT EXISTS(SELECT 1 FROM b_automation_attempts a WHERE a.rule_id=r.id AND ${finishedFollowupSql})
      AND COALESCE((SELECT unixepoch(a.created_at,'subsec') + json_extract(r.definition,'$.action.intervalHours') * 3600
        FROM b_automation_attempts a WHERE a.rule_id=r.id ORDER BY a.event_key DESC LIMIT 1),
        unixepoch(json_extract(r.definition,'$.trigger.at'),'subsec')) <= ?
    ORDER BY r.created_at,r.id LIMIT 100`, at.getTime() / 1000);
  for (const r of due) await runDocumentFollowup(db, r, JSON.parse(r.definition), at);
  return due.length;
}

async function runDocumentFollowup(db: D1Database, rule: Data, definition: Data, at: Date) {
  const { action, trigger } = definition;
  if (at.toISOString() < trigger.at) return;
  const previous = await stmt(db, "SELECT * FROM b_automation_attempts WHERE rule_id=? ORDER BY event_key DESC LIMIT 1", rule.id).first<Data>();
  if (previous && previous.status !== 'succeeded') return;
  const step = previous ? Number(previous.event_key.slice(KEY.length)) + 1 : 1;
  const final = step === action.templateIds.length + 1;
  if (step > action.templateIds.length + 1 ||
      (previous && at.getTime() < Date.parse(previous.created_at) + action.intervalHours * HOUR)) return;
  const j = await stmt(db, `SELECT j.*,c.revision client_revision FROM b_jobs j
    JOIN b_clients c ON c.id=j.client_id WHERE j.id=? AND j.client_id=? AND c.lifecycle='active' AND c.merged_into IS NULL`,
    action.jobId, definition.clientIds[0]).first<Data>();
  if (!j) return;

  // Claim, outcome, portal item and any staff alert commit together. A concurrent
  // run or a change to the job, requests or authority rolls back the entire step.
  const actor: Actor = { id: rule.principal_id, email: rule.principal_email, name: rule.principal_name, role: 'owner', channel: 'agent', label: 'Automation', agentRuleId: rule.id };
  const eventKey = KEY + step;
  const [claim, release] = guard(db, `EXISTS(SELECT 1 FROM b_automation_rules r JOIN oa_operators o ON o.id=r.principal_id
    JOIN b_jobs j ON j.id=json_extract(r.definition,'$.action.jobId') JOIN b_clients c ON c.id=j.client_id
    WHERE r.id=? AND r.status='active' AND r.principal_id=? AND r.approved_by=? AND o.status='active' AND o.role='owner' AND o.email=r.approved_by
      AND j.id=? AND j.revision=? AND j.status=? AND c.revision=?
      AND j.client_id=json_extract(r.definition,'$.clientIds[0]') AND c.lifecycle='active' AND c.merged_into IS NULL
      AND r.used<=r.budget AND (?=1 OR r.used<r.budget))
    AND NOT EXISTS(SELECT 1 FROM b_automation_attempts WHERE rule_id=? AND event_key=?)`,
    rule.id, actor.id, actor.email, j.id, j.revision, j.status, j.client_revision, Number(final), rule.id, eventKey);
  const { snapshot, labels } = await missingDocuments(db, j.id, action.contactId);
  const changes = [claim, ...guard(db, `(${requestSnapshot})=?`, j.id, action.contactId, snapshot)];
  const alert = (to: string, summary: string) => noticeStatement(db, to, { kind: 'document_followup', jobId: j.id, summary });
  let status = 'succeeded';
  let outcome: string;
  let next = '';
  if (j.status !== 'open' || !labels.length) {
    status = 'stopped';
    outcome = j.status === 'open' ? 'No document requests remain outstanding' : 'This job is no longer open for uploads';
  } else {
    try {
      // A final reviewer alert is internal. It is needed even if the client later
      // lost their link, provided files are still missing and the reviewer can see the job.
      if (final) {
        const assigned = `SELECT 1 FROM b_jobs j WHERE j.id=? AND j.reviewer_email=? AND (${reviewerAccess})`;
        insist(await stmt(db, assigned, j.id, j.reviewer_email).first(), 'The assigned reviewer cannot access this job', 409);
        changes.push(...guard(db, `EXISTS(${assigned})`, j.id, j.reviewer_email),
          alert(j.reviewer_email, 'Document requests are still outstanding after the final portal reminder.'));
        outcome = 'Assigned reviewer alerted about outstanding documents';
      } else {
        const contact = await recipientFor(db, j.client_id, 'request', action.contactId);
        insist(await stmt(db, `SELECT ${openLink} live`, j.id, contact.id, now()).first<number>('live'),
          'The selected contact has no active secure upload link', 409);
        const message = await renderPortalTemplate(db, actor, j, contact, labels, { templateId: action.templateIds[step - 1] }, true);
        const files = await portalTemplateFiles(db, message);
        const itemId = id();
        changes.push(...contactGuard(db, j.client_id, contact.id, 'request', contact.revision),
          ...guard(db, openLink, j.id, contact.id, now()),
          ...guard(db, `EXISTS(SELECT 1 FROM b_msg_templates WHERE id=? AND version=? AND deleted_at IS NULL)
            AND (?='en' OR EXISTS(SELECT 1 FROM b_msg_template_translations WHERE template_id=? AND version=? AND language=?)=?)`,
          message.templateId, message.version, message.language, message.templateId, message.version, message.language, Number(message.translated)),
          portalMessageStatement(db, itemId, j.id, actor.email, message.body, { ...message, contactId: contact.id, files }),
          audit(db, actor, 'portal.message', itemId, `Scheduled document reminder ${step}; template version ${message.version}`));
        outcome = `Portal reminder ${step} posted using template version ${message.version}`;
      }
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      status = 'blocked';
      outcome = error.message;
      next = 'Review the job and create a new approved sequence if needed.';
      changes.push(alert(actor.email, 'A scheduled document follow-up needs your attention. See its outcome in Automation.'));
    }
  }
  if (!final && status !== 'stopped') changes.push(stmt(db, 'UPDATE b_automation_rules SET used=used+1 WHERE id=?', rule.id));
  changes.push(stmt(db, `INSERT INTO b_automation_attempts(id,rule_id,version,event_key,job_id,status,outcome,next_action,created_at)
    VALUES(?,?,?,?,?,?,?,?,?)`, id(), rule.id, rule.version, eventKey, j.id, status, outcome, next, at.toISOString()),
    audit(db, actor, 'automation.document_followup', j.id, `Step ${step}: ${status}`), release);
  try { await atomic(db, actor, changes); }
  catch (error) {
    // Preview data became stale or another invocation completed this step.
    // No write escaped the batch. The next evaluation reads the live state.
    if (!(error instanceof Fault) || error.status !== 409) throw error;
  }
}
