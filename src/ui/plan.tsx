import { useEffect, useReducer, useRef, useState } from 'react';
import { api, Empty, Field, Form, today, type Row, type Run, day, when } from './common';
import { JobFlags } from './filters';
import { MoveTo, statusLabel } from './statuses';

const monday = (day: string) => { const d = new Date(day + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

/** Only the position to return to. The plan and checklist are read again on opening. */
export type PlanVisit = { week: string; who: string; jobId: string; buttonId: string; ordinal?: number };
type OpenItem = (jobId: string, buttonId: string, ordinal?: number) => void;

const taskKey = (task: Row) => `${task.job_id}:${task.ordinal}`;

// A later deadline can appear only on saved days. A task on two days and in
// the due list is still one task. Only the plan supplies its document wait.
function taskSummary(plan: Row) {
  const dates = new Map<string, string[]>(), waiting = new Set<string>();
  function include(task: Row, date?: string) {
    const key = taskKey(task);
    const planned = dates.get(key) ?? [];
    if (date) planned.push(date);
    dates.set(key, planned);
    if (task.waitingForDocuments) waiting.add(key);
  }
  for (const t of plan.tasks) include(t);
  for (const d of plan.days) for (const item of d.items) if (item.ordinal) include(item, d.date);
  return { dates, waiting: waiting.size };
}

function TaskInPlan({ task, plan, savedDay, dates, open, run }: {
  task: Row; plan: Row; savedDay?: string; dates?: string[]; open: OpenItem; run: Run;
}) {
  const { job_id, ordinal, start_date, due_date } = task;
  const { label, client, job, period } = savedDay
    ? { label: task.task, client: task.job.client_name, job: task.job.title, period: task.job.period_label }
    : task;
  const name = `${label} · ${period} · ${client} · ${job} · Task ${ordinal}`;
  const id = savedDay ? `plan-item-${task.id}` : `plan-task-${taskKey(task)}`;
  return <div className="plan-task">
    <div>
      <button className="quiet text-action" id={id} aria-describedby={`${id}-info`}
        aria-label={`${name} · Open checklist${savedDay ? ' from ' + day(savedDay) : ''}`}
        onClick={() => open(job_id, id, ordinal)}>{label} · {period}</button>
      <small className="muted">{client} · {job} · Task&nbsp;{ordinal}</small>
      <small id={`${id}-info`} className="muted">
        {start_date && <>Starts <time dateTime={start_date}>{day(start_date)}</time> · </>}
        {due_date ? <>Due <time dateTime={due_date}>{day(due_date)}</time></> : 'No due date'}
        {task.estimate_minutes && ` · ${task.estimate_minutes} min`}
        {!!dates?.length && ` · Planned ${dates.map(day).join(', ')}`}
        {task.waitingForDocuments && <strong> · Waiting for document acceptance in this plan</strong>}
      </small>
      {task.sop_url && <a href={task.sop_url} aria-label={`SOP · ${name}`} target="_blank" rel="noreferrer noopener">SOP</a>}
    </div>
    {savedDay
      ? <RemoveFromDay item={task} label={name} run={run} />
      : <PlanOn plan={plan} item={{ jobId: job_id, ordinal }} label={name} run={run} />}
  </div>;
}

function JobInPlan({ job, saved, plan, model, open, run }: {
  job: Row; saved?: Row; plan: Row; model: Row; open: OpenItem; run: Run;
}) {
  const name = `${job.client_name} · ${job.title} · ${job.period_label}`;
  const id = saved ? `plan-item-${saved.id}` : `plan-job-${job.id}`;
  return <>
    <button className="quiet text-action" id={id} aria-describedby={`${id}-status`} onClick={() => open(job.id, id)}>{name}</button>
    {' '}<small className="muted">{job.due_date ? `Due ${day(job.due_date)}` : 'No due date'}{!saved && job.planned.length > 0 && ` · planned ${job.planned.join(', ')}`}</small>
    <div className="plan-job-status" id={`${id}-status`}>
      <small className="muted">Current job status · {statusLabel(model, job.stage, job.sub_status)}</small> <JobFlags job={job} />
      {job.blocked && <small> See Checklist for the blockers on each task.</small>}
    </div>
    {saved && job.status === 'open' && <MoveTo model={model} job={job} run={run} />}
    {saved ? <RemoveFromDay item={saved} label={name} run={run} />
      : <PlanOn plan={plan} item={{ jobId: job.id }} label={name} run={run} />}
  </>;
}

function RemoveFromDay({ item, label, run }: { item: Row; label: string; run: Run }) {
  return <button className="quiet" aria-label={`Remove ${label} from ${day(item.day)}`}
    onClick={() => run(() => api(`/plan/${item.id}/delete`, {}), 'Removed from the plan')}>Remove</button>;
}

/** Put a job or task on one of the week's days. */
function PlanOn({ plan, item, label, run }: { plan: Row; item: Row; label: string; run: Run }) {
  return <select aria-label={`Plan ${label}`} value="" onChange={e => run(() => api('/plan', { ...item, email: plan.email, day: e.target.value }), 'Planned')}>
    <option value="">Plan for…</option>{plan.days.map((d: Row) => <option key={d.date} value={d.date}>{day(d.date)}</option>)}
  </select>;
}

function DocumentRequests({ plan, open }: { plan: Row; open: OpenItem }) {
  const requests: Row[] = plan.requests, hours = plan.officeHours;
  if (!requests.length) return <p>No open document requests for this plan.</p>;
  const missing = requests.filter(r => r.nextAction === 'collect').length;
  return <details open>
    <summary>Document requests · {missing} missing · {requests.length - missing} to review</summary>
    {hours && <p className="muted">
      <strong>{hours.open ? 'Within office hours' : `Next office window ${day(hours.next.date)} at ${hours.next.time}`}</strong>
      {' · Mon–Fri '}{hours.start === hours.end ? 'all day' : `${hours.start}–${hours.end}`}{' '}{hours.timeZone}
      {' · as of '}{when(hours.at)}. Check missing items manually.
    </p>}
    <ul className="list">{requests.map(r => <li key={r.id}>
      <button className="quiet text-action" id={`plan-open-${r.id}`} aria-describedby={`plan-request-${r.id}`} onClick={() => open(r.job_id, `plan-open-${r.id}`)}>
        {r.nextAction === 'review' ? 'Review' : 'Check for'} {r.label} · {r.period}
      </button>{' '}
      <small id={`plan-request-${r.id}`} className="muted">{r.client} · {r.job} · {r.status === 'received' ? 'received' : 'missing since'} {when(r.updated_at)} · job due {day(r.due_date)}</small>
    </li>)}</ul>
  </details>;
}

/**
 * The personal weekly plan (WORK-006): the jobs and tasks placed on each day,
 * with each planned job's status and move control, and the open tasks and jobs
 * due in or before the week (overdue ones flagged) to plan from.
 */
export function MyWeek({ state, open, run, tick, visit }: { state: Row; open: (id: string, visit: PlanVisit) => void; run: Run; tick: number; visit?: PlanVisit }) {
  const [week, setWeek] = useState(visit?.week ?? monday(today())), [who, setWho] = useState(visit?.who ?? ''), [plan, setPlan] = useState<Row>();
  const returnTo = useRef(visit?.buttonId);
  const [revision, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => {
    let current = true;
    setPlan(undefined);
    api(`/plan?week=${week}${who ? '&email=' + encodeURIComponent(who) : ''}`)
      .then(result => { if (current) setPlan(result); })
      .catch(e => { if (current) run(async () => { throw e; }); });
    return () => { current = false; };
  }, [week, who, tick, revision]);
  useEffect(() => {
    if (!plan || !returnTo.current) return;
    (document.getElementById(returnTo.current) ?? document.getElementById('my-week'))?.focus();
    returnTo.current = undefined;
  }, [plan]);
  const openItem: OpenItem = (jobId, buttonId, ordinal) => open(jobId, { week, who, jobId, buttonId, ordinal });
  const model = state.statusModel, owner = state.actor.role === 'owner';
  const summary = plan && taskSummary(plan);
  return <section className="panel plan-view">
    <div className="split"><h2 id="my-week" tabIndex={-1}>My week</h2>
      <Form label="Show week" submit={async data => { setWeek(monday(String(data.week))); if (owner) setWho(String(data.email ?? '')); refresh(); }}>
        <div className="row"><Field label="Week of" name="week" type="date" value={week} />
          {owner && <Field label="Whose week" name="email" required={false}><select name="email" defaultValue={who}><option value="">Mine</option>{state.people.filter((p: Row) => p.email !== state.actor.email).map((p: Row) => <option key={p.email} value={p.email}>{p.name}</option>)}</select></Field>}</div>
      </Form></div>
    {!plan || !summary ? <p>Opening your plan…</p> : <>
      <p><strong>{day(plan.weekStart)} to {day(plan.weekEnd)}</strong>{plan.email !== state.actor.email && ` · ${plan.email}`}</p>
      <p className="plan-guide"><strong>{summary.dates.size} open {summary.dates.size === 1 ? 'task' : 'tasks'}</strong>
        {' · '}<strong>{summary.waiting}</strong> waiting for document acceptance in this plan.
        {' '}Each task counts once across saved days and the due list.</p>
      <p className="muted">Only open requests last updated by the end of {day(plan.weekEnd)} ({state.firm.timeZone}) appear here or mark a task as waiting.
        {' '}Open a task’s title to see its current blockers in <strong>Checklist</strong>, even if no wait appears here.</p>
      <DocumentRequests plan={plan} open={openItem} />
      <h3>Planned days</h3>
      <ol className="list plan-days">{plan.days.map((d: Row) => <li key={d.date}><strong>{day(d.date)}</strong>
        {!d.items.length ? <small className="muted"> · nothing planned</small> : <ul className="list">{d.items.map((i: Row) => <li key={i.id}>
          {i.ordinal ? <TaskInPlan task={i} plan={plan} savedDay={d.date} open={openItem} run={run} />
            : <JobInPlan job={i.job} saved={i} plan={plan} model={model} open={openItem} run={run} />}
        </li>)}</ul>}</li>)}</ol>
      <h3>Tasks due by {day(plan.weekEnd)} or undated</h3>
      {!plan.tasks.length ? <Empty>No tasks due in this plan.</Empty> : <ul className="list">{plan.tasks.map((t: Row) => <li key={taskKey(t)}>
        <TaskInPlan task={t} plan={plan} dates={summary.dates.get(taskKey(t))} open={openItem} run={run} />
      </li>)}</ul>}
      {plan.jobs.length > 0 && <><h3>Jobs due</h3><ul className="list">{plan.jobs.map((j: Row) => <li key={j.id}>
        <JobInPlan job={j} plan={plan} model={model} open={openItem} run={run} />
      </li>)}</ul></>}
    </>}
  </section>;
}
