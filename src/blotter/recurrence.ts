// Automatic recurring work (WORK-002). A principal or reviewer approves a rule
// for one client and template. Its periods start on the first period's day in
// the chosen months (the template's own cadence, or fewer months for a custom
// schedule; a fiscal year is an annual first period in its first month), from
// the first period through the optional last period, inclusive. A period's job
// is created once the run's UTC date reaches the period start less the lead
// time in months. Its due date is the period's last day plus the rule's
// calendar days. Every period not yet held (generated, claimed or skipped) is
// created in order, so a run after downtime catches up, a restart repeats
// nothing, and a paused rule resumes the same way. A job that already exists
// for the client, template and period is claimed instead of duplicated. A job
// keeps its own due date and sign-off once created: changing the rule never
// alters an existing job.
import { jobDeadline, obligationDue } from './deadlines';
import { clientScopeParams, clientScopeSql } from './access-sql';
import { runtimeBindings, type Bindings } from '../auth.server';
import { advance } from './flow';
import { addMonths, createStatements, eligible, eligibleGuard, nextPeriod, periodLabel } from './jobs';
import { atomic, audit, date, digest, guard, human, id, insist, integer, need, now, optional, rows, stmt, text, type Actor, type Data } from './model';

const STEP = { monthly: 1, quarterly: 3, annual: 12 } as const;
type Recurrence = keyof typeof STEP;
const MAX_PER_RUN = 60;
const PREPARER_ROLES = ['preparer', 'reviewer'], REVIEWER_ROLES = ['reviewer'];
const day = (value: Date) => value.toISOString().slice(0, 10);
const shiftDays = (d: string, n: number) => day(new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000));
const monthOf = (d: string) => Number(d.slice(5, 7));

/** The rule's period starts from its first period through `until` (inclusive) or its last period. */
export function periods(rule: Data, recurrence: Recurrence, until: string) {
  const months = JSON.parse(rule.months) as number[], list: string[] = [];
  for (let start = rule.first_period, n = 0; start <= until && (!rule.end_period || start <= rule.end_period) && n < 600; start = addMonths(rule.first_period, ++n * STEP[recurrence]))
    if (months.includes(monthOf(start))) list.push(start);
  return list;
}
const createOn = (start: string, lead: number) => addMonths(start, -lead);
export const dueFor = (start: string, recurrence: Recurrence, days: number) => shiftDays(shiftDays(nextPeriod(start, recurrence), -1), days);

/** A rule's schedule: periods from last period on (and any earlier one not yet held), with what holds each or when it will be created. */
function schedule(rule: Data, recurrence: Recurrence, held: Data[], today: string, dueOf: (start: string) => string, count = 12) {
  const recent = addMonths(today, -STEP[recurrence]);
  const horizonStart = rule.first_period > today ? rule.first_period : today;
  const until = addMonths(horizonStart, rule.lead_months + STEP[recurrence] * count);
  return periods(rule, recurrence, until).filter(p => p >= recent || !held.some(h => h.period_start === p)).slice(0, count).map(p => {
    const h = held.find(x => x.period_start === p);
    return { periodStart: p, label: periodLabel(p, recurrence), createOn: createOn(p, rule.lead_months), dueDate: dueOf(p),
      state: h ? h.kind : createOn(p, rule.lead_months) <= today ? 'due' : 'scheduled', jobId: h?.job_id ?? null, note: h?.note ?? '' };
  });
}

export async function ruleBody(db: D1Database, body: Data) {
  const client = await stmt(db, "SELECT id FROM b_clients WHERE id=? AND merged_into IS NULL AND lifecycle='active'", text(body.clientId, 'Client')).first<Data>();
  insist(client, 'Client not found', 404);
  const template = await stmt(db, 'SELECT * FROM b_templates WHERE id=?', text(body.templateId, 'Template')).first<Data>();
  insist(template, 'Template not found', 404);
  const recurrence = template.recurrence as Recurrence, first = date(body.firstPeriod, 'First period starts');
  const natural = Array.from({ length: 12 / STEP[recurrence] }, (_, n) => ((monthOf(first) - 1 + n * STEP[recurrence]) % 12) + 1).sort((a, b) => a - b);
  const months = body.months === undefined || body.months === null || body.months === '' ? natural
    : [...new Set((Array.isArray(body.months) ? body.months : String(body.months).split(',')).map(m => integer(typeof m === 'string' ? m.trim() : m, 'Month', 1, 12)))].sort((a, b) => a - b);
  insist(months.length > 0 && months.every(m => natural.includes(m)), `Months: choose from this template's ${recurrence} cadence starting ${first} (${natural.join(', ')})`);
  insist(months.includes(monthOf(first)), 'The first period must start in one of the chosen months');
  const obligation = body.obligationId ? text(body.obligationId, 'Obligation') : null;
  if (obligation) await jobDeadline(db, client.id, obligation, first, recurrence);
  const end = body.endPeriod ? date(body.endPeriod, 'Last period starts') : null;
  insist(!end || end >= first, 'The last period starts before the first');
  const person = async (value: unknown, label: string, roles: string[]) => {
    const address = text(value, label, 254).toLowerCase();
    insist(await eligible(db, address, roles), `${label} must be an active practice member who can do that work`);
    return address;
  };
  return {
    client_id: client.id, template_id: template.id, months: JSON.stringify(months), first_period: first, end_period: end,
    lead_months: integer(body.leadMonths ?? 0, 'Lead time in months', 0, 24),
    // An obligation (DUE-001, DUE-003) calculates each period's due date; otherwise the firm's days after period end apply.
    ...(obligation ? { due_days: 0, due_note: 'Calculated from the client obligation', obligation_id: obligation }
      : { due_days: integer(body.dueDays, 'Due days after the period ends', 0, 366), due_note: text(body.dueNote, 'Where the due-date rule comes from', 300), obligation_id: null }),
    preparer_email: await person(body.preparerEmail, 'Preparer', PREPARER_ROLES), reviewer_email: await person(body.reviewerEmail, 'Reviewer', REVIEWER_ROLES),
    manager_email: body.managerEmail ? await person(body.managerEmail, 'Manager', REVIEWER_ROLES) : null,
    budget_minutes: body.budgetMinutes === undefined || body.budgetMinutes === null || body.budgetMinutes === '' ? null : integer(body.budgetMinutes, 'Time budget in minutes', 1, 100_000),
    recurrence,
  };
}

const dueFunction = async (db: D1Database, rule: Data) => rule.obligation_id ? obligationDue(db, rule.obligation_id) : (start: string) => dueFor(start, rule.recurrence, rule.due_days);

/** Previews a rule's schedule without saving it. */
export async function previewRule(db: D1Database, actor: Actor, body: Data) {
  need(actor, 'owner', 'reviewer');
  const rule = await ruleBody(db, body);
  return { schedule: schedule(rule, rule.recurrence, [], day(new Date()), await dueFunction(db, rule)) };
}

/** A person approves a rule; the scheduler then creates its periods. */
export async function createRule(db: D1Database, actor: Actor, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer');
  const rule = await ruleBody(db, body), ruleId = id();
  insist(!await stmt(db, 'SELECT 1 FROM b_recurrence_rules WHERE client_id=? AND template_id=?', rule.client_id, rule.template_id).first(), 'This client already has a rule for this template', 409);
  await atomic(db, actor, ruleApprovalStatements(db, actor, ruleId, rule));
  return { id: ruleId };
}

/** Native approvals can be committed together with the decision that authorized them. */
export function ruleApprovalStatements(db: D1Database, actor: Actor, ruleId: string, rule: Data) {
  return [
    ...eligibleGuard(db, rule.preparer_email, PREPARER_ROLES),
    ...eligibleGuard(db, rule.reviewer_email, REVIEWER_ROLES),
    ...(rule.manager_email ? eligibleGuard(db, rule.manager_email, REVIEWER_ROLES) : []),
    ruleInsert(db, actor, ruleId, rule),
    audit(db, actor, 'rule.approved', ruleId, `${rule.first_period}${rule.end_period ? ' to ' + rule.end_period : ''}, ${rule.lead_months} months ahead`),
  ];
}

/** Shared native/import write; imports require the existing activation review. */
export function ruleInsert(db: D1Database, actor: Actor, ruleId: string, rule: Data, imported = false) {
  return stmt(db, `INSERT INTO b_recurrence_rules(id,client_id,template_id,months,first_period,end_period,lead_months,due_days,due_note,preparer_email,reviewer_email,manager_email,budget_minutes,status,revision,approved_by,approved_at,obligation_id,restore_review)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ruleId, rule.client_id, rule.template_id, rule.months, rule.first_period, rule.end_period, rule.lead_months, rule.due_days, rule.due_note,
    rule.preparer_email, rule.reviewer_email, rule.manager_email, rule.budget_minutes, imported ? 'paused' : 'active', id(), actor.email, now(), rule.obligation_id, imported ? 1 : 0);
}

export async function rules(db: D1Database, actor: Actor) {
  need(actor, 'owner', 'reviewer');
  const scope = clientScopeSql('r.client_id'), params = clientScopeParams(actor), today = day(new Date());
  const [list, held, runs] = await Promise.all([
    rows(db, `SELECT r.*,c.name client,t.name template,t.recurrence FROM b_recurrence_rules r JOIN b_clients c ON c.id=r.client_id JOIN b_templates t ON t.id=r.template_id WHERE ${scope} ORDER BY c.name,t.name`, ...params),
    rows(db, `SELECT p.* FROM b_rule_periods p JOIN b_recurrence_rules r ON r.id=p.rule_id WHERE ${scope} ORDER BY p.period_start`, ...params),
    rows(db, `SELECT * FROM b_scheduler_runs WHERE (?='owner' OR NOT EXISTS(SELECT 1 FROM b_access_members WHERE email=?)) ORDER BY finished_at DESC LIMIT 10`, actor.role, actor.email),
  ]);
  return {
    rules: await Promise.all(list.map(async r => ({ ...r, months: JSON.parse(r.months), schedule: schedule(r, r.recurrence, held.filter(h => h.rule_id === r.id), today, await dueFunction(db, r)) }))),
    held, runs,
  };
}

async function ruleFor(db: D1Database, ruleId: string) {
  const rule = await stmt(db, 'SELECT r.*,t.recurrence FROM b_recurrence_rules r JOIN b_templates t ON t.id=r.template_id WHERE r.id=?', ruleId).first<Data>();
  insist(rule, 'Rule not found', 404);
  return rule;
}
const aligned = (rule: Data, start: string) => periods(rule, rule.recurrence, start).at(-1) === start;

/** Restored schedules are reviewed against their exact held periods before any catch-up. */
export async function activationPreview(db: D1Database, actor: Actor, ruleId: string) {
  need(actor, 'owner', 'reviewer');
  const rule = await ruleFor(db, ruleId), held = await rows(db, 'SELECT * FROM b_rule_periods WHERE rule_id=? ORDER BY period_start', ruleId), today = day(new Date());
  const through = addMonths(today, rule.lead_months), pending = periods(rule, rule.recurrence, through).filter(p => !held.some(h => h.period_start === p));
  const existing = await rows(db, 'SELECT id,period_start FROM b_jobs WHERE client_id=? AND template_id=? ORDER BY period_start', rule.client_id, rule.template_id);
  const dueOf = await dueFunction(db, rule);
  const plan = pending.map(p => ({ periodStart: p, dueDate: dueOf(p), action: existing.some(j => j.period_start === p) ? 'claim existing job' : 'create fresh job' }));
  return { ruleId, restoreReview: !!rule.restore_review, held, pending: plan, nextRunLimit: MAX_PER_RUN,
    token: await digest(JSON.stringify({ rule, held, existing, today })) };
}

export async function setRuleStatus(db: D1Database, actor: Actor, ruleId: string, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer');
  const rule = await ruleFor(db, ruleId);
  insist(['active', 'paused'].includes(body.status), 'Choose active or paused');
  if (body.status === 'active' && rule.restore_review) {
    const preview = await activationPreview(db, actor, ruleId);
    insist(body.previewToken === preview.token, 'Review this restored schedule before resuming; its pending work may have changed', 409);
  }
  const heldCount = (await stmt(db, 'SELECT COUNT(*) n FROM b_rule_periods WHERE rule_id=?', ruleId).first<Data>())!.n;
  const [check, release] = guard(db, 'EXISTS(SELECT 1 FROM b_recurrence_rules WHERE id=? AND revision=?) AND (SELECT COUNT(*) FROM b_rule_periods WHERE rule_id=?)=?', rule.id, rule.revision,ruleId,heldCount);
  await atomic(db, actor, [check, stmt(db, 'UPDATE b_recurrence_rules SET status=?,revision=?,restore_review=CASE WHEN ?=\'active\' THEN 0 ELSE restore_review END WHERE id=?', body.status, id(),body.status, rule.id), release,
    audit(db, actor, body.status === 'paused' ? 'rule.paused' : 'rule.resumed', rule.id, optional(body.reason, 'Reason', 500))]);
  return { status: body.status };
}

/** Skips a period not yet held, with a reason; it is then never generated. */
export async function skipPeriod(db: D1Database, actor: Actor, ruleId: string, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer');
  const rule = await ruleFor(db, ruleId), start = date(body.periodStart, 'Period start'), reason = text(body.reason, 'Why this period is skipped', 500);
  insist(aligned(rule, start), `${start} is not one of this rule's periods`);
  insist(!await stmt(db, 'SELECT 1 FROM b_rule_periods WHERE rule_id=? AND period_start=?', rule.id, start).first(), 'This period is already held by the rule', 409);
  await atomic(db, actor, [stmt(db, "INSERT INTO b_rule_periods(rule_id,period_start,kind,note,by_email,at) VALUES(?,?,'skipped',?,?,?)", rule.id, start, reason, actor.email, now()),
    audit(db, actor, 'rule.skipped', rule.id, `${start}: ${reason}`)]);
  return { skipped: start };
}

/** Attaches an existing job (made by hand, in bulk or by a migration) as the rule's period. */
export async function claimJob(db: D1Database, actor: Actor, ruleId: string, body: Data) {
  human(actor); need(actor, 'owner', 'reviewer');
  const rule = await ruleFor(db, ruleId);
  const j = await stmt(db, 'SELECT * FROM b_jobs WHERE id=?', text(body.jobId, 'Job')).first<Data>();
  insist(j && j.client_id === rule.client_id && j.template_id === rule.template_id, "Claim a job of this rule's client and template", 404);
  insist(aligned(rule, j.period_start), `${j.period_label} is not one of this rule's periods`);
  insist(!await stmt(db, 'SELECT 1 FROM b_rule_periods WHERE (rule_id=? AND period_start=?) OR job_id=?', rule.id, j.period_start, j.id).first(), 'This period is already held by the rule', 409);
  await atomic(db, actor, [stmt(db, "INSERT INTO b_rule_periods(rule_id,period_start,kind,job_id,by_email,at) VALUES(?,?,'claimed',?,?,?)", rule.id, j.period_start, j.id, actor.email, now()),
    audit(db, actor, 'rule.claimed', rule.id, `${j.period_label}: ${j.id}`)]);
  return { claimed: j.id };
}

/**
 * One scheduler run as of `at` (UTC date): for each active rule, every period
 * through its creation horizon that is not yet held is claimed (a job already
 * exists) or created, in order. Rules whose people can no longer do the work
 * are held and listed in the run, never assigned to someone else.
 */
export async function runRules(env: Bindings, at: Date, trigger: 'cron' | 'manual') {
  const db = runtimeBindings(env).DB, today = day(at);
  const list = await rows(db, "SELECT r.*,t.recurrence FROM b_recurrence_rules r JOIN b_templates t ON t.id=r.template_id JOIN b_clients c ON c.id=r.client_id WHERE r.status='active' AND c.lifecycle='active' AND c.merged_into IS NULL");
  let created = 0, claimed = 0;
  const held: string[] = [], made: string[] = [];
  for (const rule of list) {
    const template = await stmt(db, 'SELECT * FROM b_templates WHERE id=?', rule.template_id).first<Data>();
    const taken = new Set((await rows(db, 'SELECT period_start FROM b_rule_periods WHERE rule_id=?', rule.id)).map(r => r.period_start));
    const due = periods(rule, rule.recurrence, addMonths(today, rule.lead_months)).filter(p => !taken.has(p)).slice(0, MAX_PER_RUN);
    if (!due.length) continue;
    const people = await Promise.all([eligible(db, rule.preparer_email, PREPARER_ROLES), eligible(db, rule.reviewer_email, REVIEWER_ROLES), !rule.manager_email || eligible(db, rule.manager_email, REVIEWER_ROLES)]);
    for (const start of due) {
      const existing = await stmt(db, 'SELECT id FROM b_jobs WHERE client_id=? AND template_id=? AND period_start=?', rule.client_id, rule.template_id, start).first<Data>();
      const [check, release] = guard(db, "EXISTS(SELECT 1 FROM b_recurrence_rules WHERE id=? AND revision=? AND status='active') AND NOT EXISTS(SELECT 1 FROM b_rule_periods WHERE rule_id=? AND period_start=?)", rule.id, rule.revision, rule.id, start);
      const who = 'Blotter scheduler';
      const log = (action: string, detail: string) => stmt(db, 'INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,?,?)', id(), `${who} (rule approved by ${rule.approved_by})`, action, rule.id, detail, now());
      try {
        if (existing) {
          if (await stmt(db, 'SELECT 1 FROM b_rule_periods WHERE job_id=?', existing.id).first()) continue;
          await db.batch([check, stmt(db, "INSERT INTO b_rule_periods(rule_id,period_start,kind,job_id,by_email,at) VALUES(?,?,'claimed',?,?,?)", rule.id, start, existing.id, who, now()), release, log('rule.claimed', `${start}: ${existing.id}`)]);
          claimed++;
          continue;
        }
        if (!people.every(Boolean)) { held.push(`${rule.id} ${start}: an assigned person can no longer do this work`); break; }
        const jobId = id(), actor: Actor = { id: '', email: rule.approved_by, name: '', role: 'owner', channel: 'person' };
        const deadline = rule.obligation_id ? await jobDeadline(db, rule.client_id, rule.obligation_id, start, rule.recurrence) : null;
        const values = { id: jobId, clientId: rule.client_id, periodStart: start, dueDate: deadline?.dueDate ?? dueFor(start, rule.recurrence, rule.due_days), dueNote: deadline?.dueNote ?? rule.due_note,
          preparer: rule.preparer_email, reviewer: rule.reviewer_email, manager: rule.manager_email };
        await db.batch([check, ...await createStatements(db, actor, template!, values), ...(deadline ? [deadline.statement(jobId)] : []),
          stmt(db, 'UPDATE b_jobs SET budget_minutes=? WHERE id=?', rule.budget_minutes, jobId),
          stmt(db, "INSERT INTO b_rule_periods(rule_id,period_start,kind,job_id,by_email,at) VALUES(?,?,'generated',?,?,?)", rule.id, start, jobId, who, now()), release,
          log('rule.generated', `${start}: ${jobId}`)]);
        created++; made.push(jobId);
      } catch (error) {
        // Another run took this period first (guard or unique key); nothing was written.
        if (!/b_guard|UNIQUE|constraint/i.test(String(error))) throw error;
      }
    }
  }
  await stmt(db, 'INSERT INTO b_scheduler_runs(id,trigger,as_of,created,claimed,held,finished_at) VALUES(?,?,?,?,?,?,?)', id(), trigger, today, created, claimed, JSON.stringify(held), now()).run();
  await advance(env, made);
  return { asOf: today, created, claimed, held };
}

/** Run now: a principal or reviewer runs the scheduler at once. */
export async function runNow(env: Bindings, actor: Actor) {
  human(actor); need(actor, 'owner', 'reviewer');
  return runRules(env, new Date(), 'manual');
}
