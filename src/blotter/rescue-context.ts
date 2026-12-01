// Live principal inspection and human approval of preparation coverage.
import { capacity, DEFAULT_WEEKLY, shift, weekOf } from './capacity';
import { coverageGrantSql, coverageMembersSql, coverageOnLeave, coverageRoleIssue, saveCoverage } from './coverage';
import { deadlineFor, obligations } from './deadlines';
import { readiness } from './readiness';
import { flowSteps, pendingStep } from './flow';
import { atomic, audit, date, digest, email, guard, human, insist, rows, stmt, text, type Actor, type Data } from './model';

function principal(actor: Actor) {
  human(actor);
  insist(actor.channel === 'person' && actor.role === 'owner' && actor.sessionId && !actor.automation && !actor.doorAgent,
    'Only a signed-in principal can use deadline-risk context', 403);
}

function rescueSelection(query: Data) {
  const week = date(query.week, 'Week starting');
  insist(new Date(week + 'T00:00:00Z').getUTCDay() === 1, 'Choose a Monday for the selected week');
  const end = shift(week, 6), clientIds = [...new Set(text(query.clients, 'Selected clients', 1100).split(',').map(v => text(v, 'Client', 100)))].sort();
  insist(clientIds.length <= 10, 'Select at most 10 clients');
  return { week, end, clientIds };
}

const erasedDocuments = (jobId: string) => `EXISTS(SELECT 1 FROM b_requests r JOIN b_files f ON f.request_id=r.id
  WHERE r.job_id=${jobId} AND r.organizer_active=1 AND f.erased_at IS NOT NULL)`;
const erasedDocumentsMessage = 'A selected job has erased document sources; inspect its retained records separately';

export async function rescueContext(db: D1Database, actor: Actor, query: Data) {
  principal(actor);
  const { week, end, clientIds } = rescueSelection(query);
  const clients: Data[] = [], guards: D1PreparedStatement[] = [];
  for (const clientId of clientIds) {
    const client = await stmt(db, "SELECT id,name,revision FROM b_clients WHERE id=? AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL", clientId).first<Data>();
    insist(client, 'Select only current active, unerased clients', 404);
    clients.push({ id: client.id, name: client.name, href: `/api/blotter/clients/${client.id}/detail` });
    guards.push(...guard(db, "EXISTS(SELECT 1 FROM b_clients WHERE id=? AND revision=? AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL)", client.id, client.revision));
  }
  const selected = JSON.stringify(clientIds);
  const jobs = await rows(db, `SELECT j.* FROM b_jobs j LEFT JOIN b_job_deadlines d ON d.job_id=j.id
    WHERE j.client_id IN (SELECT value FROM json_each(?)) AND j.status IN ('open','review')
    AND (j.due_date<=? OR d.internal_due BETWEEN ? AND ? OR d.statutory_due BETWEEN ? AND ?
      OR (d.extension_recorded_at IS NOT NULL OR d.extension_automatic=1) AND d.extension_due BETWEEN ? AND ?)
    ORDER BY j.due_date,j.id LIMIT 51`, selected, end, week, end, week, end, week, end);
  insist(jobs.length <= 50, 'This selection exceeds 50 open jobs; select fewer clients', 409);
  const load = await capacity(db, actor, { week }), lines: Data[] = [];
  const selectedJobs = new Set(jobs.map(j => j.id));
  for (const j of jobs) {
    const href = `/api/blotter/jobs/${j.id}`;
    // An erased source is never reinterpreted as a newly missing document.
    insist(!await stmt(db, `SELECT 1 WHERE ${erasedDocuments('?')}`, j.id).first(), erasedDocumentsMessage, 409);
    const [rawDeadline, map, tasks] = await Promise.all([deadlineFor(db, j.id), readiness(db, actor, j.id), flowSteps(db, j)]);
    const deadline = rawDeadline as Data | null;
    let obligation: Data | null = null;
    if (deadline) {
      const found: Data | undefined = (await obligations(db, actor, j.client_id)).obligations.find((o: Data) => o.id === deadline.obligation_id);
      insist(found?.rule && found.rule.key === deadline.rule_key && found.rule.version === deadline.rule_version,
        'Deadline source changed or is unavailable; review the obligation first', 409);
      if (deadline.filing_file_id) insist(await stmt(db, 'SELECT 1 FROM b_files WHERE id=? AND job_id=? AND erased_at IS NULL', deadline.filing_file_id, j.id).first(), 'Filing source is unavailable', 409);
      obligation = { id: found.id, ruleKey: deadline.rule_key, ruleVersion: deadline.rule_version,
        sourceUrl: deadline.source_url, sourceTitle: deadline.source_title, state: found.state,
        fiscalYearEnd: found.fiscal_year_end, internalDays: found.internal_days,
        href: `/api/blotter/clients/${j.client_id}/obligations`, ruleHref: '/api/blotter/deadlines' };
    }
    const requestSources = await rows(db, 'SELECT id,ordinal,label FROM b_requests WHERE job_id=? AND organizer_active=1 ORDER BY ordinal', j.id);
    const requests = map.documents.filter(r => r.state !== 'validated').map(r => ({ id: r.id, label: r.label, status: r.status, state: r.state, href }));
    const open = tasks.filter(t => !['done', 'not_applicable'].includes(t.state));
    const people = [...new Set([j.preparer_email, j.reviewer_email, ...open.map(t => t.owner)].filter(Boolean))] as string[];
    const risks: Data[] = [];
    const add = (code: string, reason: string, facts: Data = {}) => risks.push({ code, reason, jobId: j.id, jobHref: href,
      obligationId: obligation?.id ?? null, ruleKey: obligation?.ruleKey ?? null, ruleVersion: obligation?.ruleVersion ?? null, ...facts });
    for (const r of requests) add('document', `${r.label}: ${r.state === 'missing' ? 'missing document' : 'received evidence still needs human acceptance'}`, { requestId: r.id, requestHref: r.href });
    for (const t of open) {
      for (const reason of t.blockers) add('dependency', reason, { taskOrdinal: t.ordinal, prerequisiteJobId: t.prerequisite?.id ?? null,
        prerequisiteJobHref: t.prerequisite ? `/api/blotter/jobs/${t.prerequisite.id}` : null,
        requestIds: requestSources.filter(r => (JSON.parse(t.after_requests) as number[]).includes(r.ordinal)).map(r => r.id) });
      if (!t.estimate_minutes) add('estimate', `${t.label}: insufficient estimates; remaining minutes are unknown`, { taskOrdinal: t.ordinal });
      if (!t.owner) add('unassigned', `${t.label}: no recorded task owner`, { taskOrdinal: t.ordinal });
    }
    if (!j.review_estimate_minutes) add('estimate', 'Review: insufficient estimates; remaining minutes are unknown');
    if (!deadline) add('date_source', 'Sourced obligation unavailable; working date is practitioner-recorded');
    if (j.due_date < week) add('past_due', `Working date ${j.due_date} is before the selected week`);
    for (const address of people) {
      const p = load.people.find(p => p.email === address);
      if (!p) { add('capacity_unknown', 'An assigned person is not currently active; capacity is unavailable', { person: address }); continue; }
      if (!p.hoursSet) add('capacity_default', `${p.name}: weekly hours use the capacity default`, { person: address });
      if (!p.skills.length) add('skills_unknown', `${p.name}: skills are not recorded; suitability is not inferred`, { person: address });
      if (p.overloaded) add('over_capacity', `${p.name}: weekly demand exceeds availability by ${p.overMinutes} minutes`, { person: address });
      for (const block of p.blocks.filter(b => b.kind === 'leave' && b.startsOn <= j.due_date))
        add('leave', `${p.name}: recorded leave ${block.startsOn} to ${block.endsOn} before the working date`, { person: address, blockId: block.id });
    }
    lines.push({ id: j.id, clientId: j.client_id, title: j.title, period: j.period_label, href, people, obligation,
      preparer: j.status === 'open' && j.due_date >= week && j.due_date <= end ? j.preparer_email : null,
      dates: { working: j.due_date, workingSource: j.due_note, statutory: deadline?.statutory_due ?? null,
        original: deadline?.original_due ?? null, shiftNote: deadline?.shift_note ?? null, internal: deadline?.internal_due ?? null,
        extension: deadline ? { due: deadline.extension_due, applies: deadline.extended, form: deadline.extension_form,
          automatic: !!deadline.extension_automatic, recordedBy: deadline.extension_recorded_by, recordedAt: deadline.extension_recorded_at } : null,
        relief: deadline?.relief_due ?? null, override: deadline?.override_due ?? null }, requests,
      tasks: open.map(t => ({ ordinal: t.ordinal, label: t.label, owner: t.owner, due: t.due_date ?? j.due_date,
        estimateMinutes: t.estimate_minutes, state: t.state, blockers: t.blockers, href,
        dependencies: { tasks: JSON.parse(t.after_steps),
          requests: requestSources.filter(r => (JSON.parse(t.after_requests) as number[]).includes(r.ordinal)).map(r => ({ ...r, href })),
          job: t.prerequisite ? { id: t.prerequisite.id, title: t.prerequisite.title, status: t.prerequisite.status, href: `/api/blotter/jobs/${t.prerequisite.id}` } : null,
          templateId: t.after_template, gate: t.after_gate } })), risks });
    guards.push(...guard(db, 'EXISTS(SELECT 1 FROM b_jobs WHERE id=? AND revision=?)', j.id, j.revision));
  }
  const assigned = new Set(lines.flatMap(j => j.people));
  const people = load.people.filter(p => assigned.has(p.email)).map(p => ({ ...p,
    // Firm-wide numerical demand includes competing work, without copying other clients' records.
    jobs: p.jobs.filter(j => selectedJobs.has(j.jobId)).sort((a, b) => a.due.localeCompare(b.due) || a.jobId.localeCompare(b.jobId) || (a.ordinal ?? 0) - (b.ordinal ?? 0)), blocks: p.blocks.map(b => b.jobId && !selectedJobs.has(b.jobId)
      ? { ...b, jobId: null, label: 'Other recorded commitment' } : b).sort((a, b) => a.startsOn.localeCompare(b.startsOn) || a.id.localeCompare(b.id)),
    href: `/api/blotter/capacity?week=${week}`, demandScope: 'All firm work due in the week; only selected job details shown' })).sort((a, b) => a.email.localeCompare(b.email));
  await atomic(db, actor, [...guards, audit(db, actor, 'rescue.context_inspected', week, JSON.stringify({ clientIds, jobIds: jobs.map(j => j.id) }))]);
  return { weekStart: week, weekEnd: end, clientIds, clients, jobs: lines, people,
    coverage: { ledger: 'Unavailable: authorized LEDGER-001 context is not connected',
      estimates: 'Insufficient estimates are unknown demand, never zero remaining work. Past-due work is not counted in weekly capacity demand.',
      readiness: 'Native request and dependency context only; document sufficiency and client response history require human judgment.',
      plan: 'A rebalance covers preparation capacity only. Other deadline risks still need a principal’s review.' } };
}

// Read the rebalance inputs as one snapshot and compare them again inside the
// approval batch. Job revisions alone miss estimates, competing work and leave.
const REBALANCE_INPUTS = `WITH selection(week,week_end,preparer,clients) AS (VALUES(?,?,?,?)),
selected_clients AS (
  SELECT id,revision,name FROM b_clients WHERE id IN (SELECT value FROM selection,json_each(selection.clients))
    AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL ORDER BY id
), candidates AS (
  SELECT j.id,j.revision,j.client_id,j.preparer_email,j.reviewer_email,j.partner_email,j.due_date,
    j.title,j.period_label,c.name client,w.name work_type,${erasedDocuments('j.id')} erased_documents,
    EXISTS(SELECT 1 FROM b_job_deadlines d WHERE d.job_id=j.id AND d.filing_file_id IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM b_files f WHERE f.id=d.filing_file_id AND f.job_id=j.id AND f.erased_at IS NULL)) unavailable_filing
  FROM b_jobs j JOIN selected_clients c ON c.id=j.client_id JOIN b_work_types w ON w.id=j.work_type_id CROSS JOIN selection
  WHERE j.status='open' AND j.preparer_email=selection.preparer AND j.due_date BETWEEN selection.week AND selection.week_end
  ORDER BY j.due_date,j.id LIMIT 51
), tasks AS (
  SELECT j.id job_id,s.ordinal,s.assignee_role,s.assignee_email,s.estimate_minutes,
    COALESCE(s.assignee_email,CASE s.assignee_role WHEN 'preparer' THEN j.preparer_email
      WHEN 'reviewer' THEN j.reviewer_email WHEN 'manager' THEN COALESCE(NULLIF(j.manager_email,''),j.reviewer_email) END) owner,
    COALESCE(date(CASE s.due_anchor WHEN 'start' THEN j.period_start WHEN 'due' THEN j.due_date END,
      printf('%+d days',s.due_offset)),j.due_date) due
  FROM b_job_steps s JOIN b_jobs j ON j.id=s.job_id JOIN b_work_types w ON w.id=j.work_type_id
  WHERE j.status<>'signed_off' AND ${pendingStep('s')}
), weekly_work AS (
  SELECT owner,estimate_minutes FROM tasks CROSS JOIN selection WHERE due BETWEEN selection.week AND selection.week_end
  UNION ALL
  SELECT j.reviewer_email,j.review_estimate_minutes FROM b_jobs j JOIN b_work_types w ON w.id=j.work_type_id CROSS JOIN selection
    WHERE j.status<>'signed_off' AND j.due_date BETWEEN selection.week AND selection.week_end
), demand AS (
  SELECT owner,SUM(estimate_minutes) minutes,MAX(COALESCE(estimate_minutes,0)=0) unknown FROM weekly_work GROUP BY owner
), staff AS (${coverageMembersSql})
SELECT json_object(
  'clients', (SELECT json_group_array(json_array(id,revision)) FROM selected_clients),
  'jobs', (SELECT json_group_array(json_object('id',id,'revision',revision,'client_id',client_id,
    'preparer_email',preparer_email,'reviewer_email',reviewer_email,'partner_email',partner_email,
    'due_date',due_date,'title',title,'period_label',period_label,'client',client,'work_type',work_type,
    'erased_documents',erased_documents,'unavailable_filing',unavailable_filing)) FROM candidates),
  'work', (SELECT json_group_array(json_array(job_id,due,estimate_minutes))
    FROM (SELECT * FROM tasks WHERE assignee_role='preparer' AND assignee_email IS NULL
      AND job_id IN (SELECT id FROM candidates) ORDER BY job_id,ordinal)),
  'people', (SELECT json_group_array(json_array(email,name,weekly_minutes,skills,COALESCE(minutes,0),COALESCE(unknown,0)))
    FROM (SELECT p.*,s.weekly_minutes,s.skills,d.minutes,d.unknown FROM staff p
      LEFT JOIN b_capacity s USING(email) LEFT JOIN demand d ON d.owner=p.email ORDER BY email,role)),
  'grants', (SELECT json_group_array(json_array(client_id,email)) FROM (
    SELECT c.id client_id,p.email FROM selected_clients c CROSS JOIN staff p
      WHERE ${coverageGrantSql('c.id', 'p.email', "p.role='owner'")} ORDER BY c.id,p.email)),
  'blocks', (SELECT json_group_array(json_array(id,email,kind,starts_on,ends_on,minutes_per_day))
    FROM (SELECT b.* FROM b_capacity_blocks b CROSS JOIN selection WHERE starts_on<=selection.week_end AND ends_on>=selection.week ORDER BY id))
) AS snapshot`;

type Load = { email: string; name: string; demandMinutes: number; availableMinutes: number };
type Candidate = { job: Data; minutes: number; recipients: Load[] };
type Move = { candidate: Candidate; recipient: Load };
type RebalanceInputs = {
  clients: [id: string, revision: string][];
  jobs: Data[];
  work: [jobId: string, due: string, minutes: number | null][];
  people: [email: string, name: string, weekly: number | null, skills: string | null, demand: number, unknown: number][];
  grants: [clientId: string, email: string][];
  blocks: [id: string, person: string, kind: string, startsOn: string, endsOn: string, minutesPerDay: number | null][];
};

function bestMoves(candidates: Candidate[], excess: number) {
  const fits = (c: Candidate, p: Load, extra = 0) => p.demandMinutes + c.minutes + extra <= p.availableMinutes;
  let best: Move[] = [], relief = 0;
  const consider = (moves: Move[], minutes: number) => {
    const useful = Math.min(minutes, excess), current = Math.min(relief, excess);
    if (useful < current || (useful === current && (moves.length > best.length || (moves.length === best.length && minutes >= relief)))) return;
    best = moves; relief = minutes;
  };
  for (const candidate of candidates) {
    const recipient = candidate.recipients.find(p => fits(candidate, p));
    if (recipient) consider([{ candidate, recipient }], candidate.minutes);
  }
  if (relief >= excess) return best;
  for (const [i, first] of candidates.entries()) {
    for (const second of candidates.slice(i + 1)) {
      const mates = second.recipients.filter(p => fits(second, p));
      for (const recipient of first.recipients.filter(p => fits(first, p))) {
        const other = mates.find(p => p.email !== recipient.email || fits(second, p, first.minutes));
        if (!other) continue;
        consider([{ candidate: first, recipient }, { candidate: second, recipient: other }], first.minutes + second.minutes);
        break;
      }
    }
  }
  return best;
}

function describeMoves(from: Load, moves: Move[]) {
  const changes = new Map<Load, number>([[from, 0]]);
  const lines = moves.map(({ candidate: { job: j, minutes }, recipient }) => {
    changes.set(from, changes.get(from)! - minutes);
    changes.set(recipient, (changes.get(recipient) ?? 0) + minutes);
    return { jobId: j.id, revision: j.revision, work: `${j.client} · ${j.title} · ${j.period_label}`, workType: j.work_type,
      minutes, from: { preparer: j.preparer_email, reviewer: j.reviewer_email, dueDate: j.due_date },
      to: { preparer: recipient.email, reviewer: j.reviewer_email, dueDate: j.due_date } };
  });
  const workloads = [...changes].map(([p, difference]) => ({
    email: p.email, name: p.name, demandBefore: p.demandMinutes, demandAfter: p.demandMinutes + difference, availableMinutes: p.availableMinutes,
  }));
  return { lines, workloads };
}

function overloadedAlternative(moves: Move[]): Move[] {
  const minutes = moves.reduce((sum, m) => sum + m.candidate.minutes, 0);
  const shared = moves[0]?.candidate.recipients.find(p => p.demandMinutes + minutes > p.availableMinutes &&
    moves.every(m => m.candidate.recipients.includes(p)));
  if (shared) return moves.map(({ candidate }) => ({ candidate, recipient: shared }));
  for (const { candidate } of moves) {
    const recipient = candidate.recipients.find(p => p.demandMinutes + candidate.minutes > p.availableMinutes);
    if (recipient) return [{ candidate, recipient }];
  }
  return [];
}

async function rebalance(db: D1Database, actor: Actor, query: Data) {
  principal(actor);
  const { week, end, clientIds } = rescueSelection(query), person = email(query.person, 'Preparer');
  const inputs = [week, end, person, JSON.stringify(clientIds)];
  const snapshot = await stmt(db, REBALANCE_INPUTS, ...inputs).first<string>('snapshot');
  insist(snapshot, 'Capacity data is unavailable', 409);
  const source = JSON.parse(snapshot) as RebalanceInputs;
  insist(source.clients.length === clientIds.length, 'Select only current active, unerased clients', 404);
  insist(source.jobs.length <= 50, 'This selection exceeds 50 open jobs; select fewer clients', 409);
  insist(!source.jobs.some(j => j.erased_documents), erasedDocumentsMessage, 409);
  insist(!source.jobs.some(j => j.unavailable_filing), 'A selected job has an unavailable filing source', 409);
  const people = source.people.map(([email, name, weekly, skills, demandMinutes, unknown]) => {
    const blocks = source.blocks.filter(b => b[1] === email).map(([id, , kind, startsOn, endsOn, minutesPerDay]) =>
      ({ id, kind, startsOn, endsOn, starts_on: startsOn, ends_on: endsOn, minutes_per_day: minutesPerDay }));
    return { email, name, skills: JSON.parse(skills ?? '[]') as string[], demandMinutes, unknown, blocks,
      availableMinutes: weekOf(weekly ?? DEFAULT_WEEKLY, blocks, week).available };
  });
  const from = people.find(p => p.email === person);
  insist(from, 'Select a current active preparer', 409);
  const permitted = new Set(source.grants.map(pair => JSON.stringify(pair)));
  const candidates: Candidate[] = [];
  for (const job of source.jobs) {
    const tasks = source.work.filter(([jobId]) => jobId === job.id);
    if (!tasks.length || tasks.some(([, due, minutes]) => !minutes || due < week || due > job.due_date)) continue;
    const dates = [job.due_date, ...tasks.map(t => t[1])];
    const recipients = people.filter(p => p.email !== person && !p.unknown &&
      permitted.has(JSON.stringify([job.client_id, p.email])) && p.skills.includes(String(job.work_type).toLowerCase()) &&
      !coverageRoleIssue(job, p.email, 'preparer', [job.reviewer_email, job.partner_email]) &&
      !dates.some(due => coverageOnLeave(p.blocks, due)))
      .sort((a, b) => (b.availableMinutes - b.demandMinutes) - (a.availableMinutes - a.demandMinutes) || a.email.localeCompare(b.email));
    candidates.push({ job, minutes: tasks.reduce((sum, t) => sum + t[2]!, 0), recipients });
  }
  const excess = from.demandMinutes - from.availableMinutes;
  const moves = excess > 0 ? bestMoves(candidates, excess) : [];
  const recommended = describeMoves(from, moves);
  const blocked = overloadedAlternative(moves);
  const alternative = blocked.length ? describeMoves(from, blocked) : null;
  const result = { weekStart: week, weekEnd: end, clientIds, person, recommended, alternative };
  const fingerprint = await digest(JSON.stringify([actor.id, actor.accessRevision, snapshot, result]));
  const checks = [
    ...guard(db, `(${REBALANCE_INPUTS})=?`, ...inputs, snapshot),
    ...guard(db, `EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id
      WHERE s.id=? AND s.operator_id=? AND s.revoked_at IS NULL AND s.operator_version=o.version AND s.expires_at>unixepoch('subsec')*1000)`,
    actor.sessionId, actor.id),
  ];
  return { plan: { ...result, fingerprint }, checks };
}

export async function previewRebalance(db: D1Database, actor: Actor, query: Data) {
  const { plan, checks } = await rebalance(db, actor, query);
  await atomic(db, actor, [...checks, audit(db, actor, 'rescue.rebalance_previewed', plan.weekStart,
    JSON.stringify({ clientIds: plan.clientIds, jobIds: plan.recommended.lines.map(l => l.jobId) }))]);
  return plan;
}

export async function approveRebalance(db: D1Database, actor: Actor, body: Data) {
  const { plan, checks } = await rebalance(db, actor, body);
  insist(body.fingerprint === plan.fingerprint, 'The workload rebalance changed. Preview it again before approving.', 409);
  // Coverage history retains assignment facts and job references. Client
  // names, work titles and recorded due-date notes stay on their source rows.
  const lines = plan.recommended.lines.map(({ jobId, revision, from, to, minutes }) => ({
    jobId, revision, from, to, minutes, action: 'change',
  }));
  insist(lines.length, 'There are no preparation moves to approve', 409);
  return saveCoverage(db, actor, {
    person: plan.person, reason: 'overload', startsOn: plan.weekStart, endsOn: plan.weekEnd, lines, conflicts: [],
    notifications: lines.flatMap(l => [
      { to: l.to.preparer, jobId: l.jobId, summary: `You now prepare this job, due ${l.to.dueDate}` },
      { to: plan.person, jobId: l.jobId, summary: `${l.to.preparer} now prepares this job, due ${l.to.dueDate}` },
    ]),
  }, { checks, preparerOnly: true });
}
