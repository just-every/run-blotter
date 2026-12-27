import { StaffSignatures } from './signatures';
import { Blotter, Empty, Field, Status, type Row, type Run, api, day, who } from './common';
import { JobDetail } from './job';
import { ReassignBulk } from './bulk';
import { MyTimesheet } from './timesheet';
import { CalendarConsent, SuggestedTime, MailSuggestionSettings } from './suggestions';
import { MyAlerts } from './discussions';
import { MyWeek, type PlanVisit } from './plan';
import { Calendar } from './calendar';
import { Notices } from './notices';
import { useEffect, useState } from 'react';
import { AssigneeAndDueFilters } from './filters';
import { Board, statusLabel } from './statuses';

export function Jobs({ state, jobId, open, run, tick }: { state: Row; jobId: string; open: (id: string) => void; run: Run; tick: number }) {
  const [order, setOrder] = useState('active');
  const [visit, setVisit] = useState<PlanVisit>();
  const view = (id: string, fromPlan?: PlanVisit) => { setVisit(fromPlan); open(id); };
  if (jobId) return <JobDetail key={jobId} jobId={jobId} taskOrdinal={visit?.jobId === jobId ? visit.ordinal : undefined}
    actor={state.actor} people={state.people} back={() => open('')} open={view} run={run} tick={tick} />;
  return <JobList order={order} setOrder={setOrder} state={state} open={view} visit={visit} run={run} tick={tick} />;
}

const clearFilters = { assignee: '', dueFrom: '', dueTo: '' };

function JobList({ state, open, visit, run, tick, order, setOrder }: {
  order: string; setOrder: (value: string) => void; state: Row; open: (id: string, visit?: PlanVisit) => void; visit?: PlanVisit; run: Run; tick: number;
}) {
  const [view, setView] = useState<'list' | 'board' | 'calendar'>('list');
  const [filter, setFilter] = useState<Row>(clearFilters);
  const [jobs, setJobs] = useState<Row[]>();
  const [unfiltered, setUnfiltered] = useState<{ jobs: Row[]; tick: number }>();
  const [error, setError] = useState('');
  const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value)).toString();
  useEffect(() => {
    if (view !== 'list') return;
    let current = true;
    setJobs(undefined);
    setError('');
    api('/queue' + (query ? '?' + query : '')).then(rows => {
      if (!current) return;
      setJobs(rows);
      if (!query) setUnfiltered({ jobs: rows, tick });
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [query, tick, view]);

  if (!unfiltered && !error) return <Blotter><p role="status">Loading jobs…</p></Blotter>;
  // A successful workspace action also supplies a fresh unfiltered list via /state.
  const allJobs = unfiltered?.tick === tick ? unfiltered.jobs : state.jobs;
  const people = [...state.people, state.actor];
  const assigned = new Set<string>(allJobs.flatMap((j: Row) =>
    [j.preparer_email, j.reviewer_email, j.manager_email, j.partner_email].filter(Boolean)));
  const assignees = [...assigned].map(email => ({ email, name: who(people, email) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const none = !allJobs.length;
  const list = view === 'list' && !none;
  // One toolbar: the list's filters on the left, the other views on the right.
  return <><section className="panel jobs-panel">
    <div className={list ? 'jobs-toolbar' : 'jobs-toolbar jobs-toolbar-views'}>
      {list && <div className="jobs-filters">
        <Field label="Sort by" name="order"><select name="order" value={order} onChange={e => setOrder(e.target.value)}>
          <option value="active">Active first</option>
          <option value="due">Due date</option>
          <option value="completed">Completed first</option>
        </select></Field>
        <AssigneeAndDueFilters people={assignees} filter={filter} set={setFilter} />
        {query && <button className="quiet" onClick={() => setFilter(clearFilters)}>Clear filters</button>}
      </div>}
      <div className="jobs-views">
        {!none && <button className="quiet" aria-pressed={view === 'board'} onClick={() => setView(view === 'board' ? 'list' : 'board')}>{view === 'board' ? 'Show list' : 'Show board'}</button>}
        <button className="quiet" aria-pressed={view === 'calendar'} onClick={() => setView(view === 'calendar' ? 'list' : 'calendar')}>{view === 'calendar' ? 'Show list' : 'Show calendar'}</button>
      </div>
    </div>
    {view === 'board' && !none ? <Board state={state} open={open} run={run} tick={tick} /> : view === 'calendar' ? <Calendar state={state} open={open} run={run} tick={tick} />
      : none ? <Empty>{state.actor.role === 'preparer' ? 'No jobs are assigned to you yet.' : 'No jobs yet. Add a client and a template under Clients & templates, then start a job.'}</Empty> : <>
      {error ? <p className="error" role="alert">{error}</p>
        : !jobs ? <p role="status">Loading jobs…</p>
        : !jobs.length ? <Empty>No jobs match these filters.</Empty>
        : <QueueTable jobs={orderedJobs(jobs, order)} people={people} model={state.statusModel} open={open} />}
    </>}
    {!none && state.actor.role !== 'preparer' && !state.actor.accessScoped && !state.actor.readOnly && <details><summary>Reassign or reschedule in bulk</summary><ReassignBulk state={{ ...state, jobs: allJobs }} run={run} /></details>}
  </section>
    {!none && <MyWeek state={state} open={open} visit={visit} run={run} tick={tick} />}
    <Notices actor={state.actor} run={run} tick={tick} />
    {none
    ? <section className="panel"><h2>Suggested time</h2><MailSuggestionSettings run={run} tick={tick} /></section>
    : <><StaffSignatures run={run} tick={tick} /><MyAlerts tick={tick} open={open} />{!state.actor.accessScoped&&<><MyTimesheet actor={state.actor} people={state.people} run={run} tick={tick} /><SuggestedTime run={run} tick={tick} open={open} /></>}{state.actor.accessScoped && <section className="panel"><h2>Suggested time</h2><MailSuggestionSettings run={run} tick={tick} /><CalendarConsent run={run} tick={tick} /></section>}</>}</>;
}

// The queue arrives in due date and client order. Keep that order within each group.
function orderedJobs(jobs: Row[], order: string) {
  if (order === 'due') return jobs;
  const completed = (j: Row) => Number(j.status === 'signed_off');
  const direction = order === 'active' ? 1 : -1;
  return [...jobs].sort((a, b) => direction * (completed(a) - completed(b)));
}

function QueueTable({ jobs, people, model, open }: { jobs: Row[]; people: Row[]; model: Row; open: (id: string) => void }) {
  return <table className="table queue" aria-label="Jobs queue">
    <thead><tr><th>Due</th><th>Client</th><th>Job</th><th>Preparer</th><th>Reviewer</th><th>Status</th><th>Outstanding</th><th><span className="sr-only">View</span></th></tr></thead>
    <tbody>{jobs.map(j => <tr key={j.id}>
      <td data-label="Due">{day(j.due_date)}</td>
      <td data-label="Client" id={`client-${j.id}`}>{j.client_name}</td>
      <td data-label="Job" id={`job-${j.id}`}>{j.title} · {j.period_label}</td>
      <td data-label="Preparer">{who(people, j.preparer_email)}</td>
      <td data-label="Reviewer">{who(people, j.reviewer_email)}</td>
      <td data-label="Status"><Status value={j.status} /> <small className="muted">{j.work_type && j.work_type !== j.title ? `${j.work_type} · ` : ''}{statusLabel(model, j.stage, j.sub_status)}</small></td>
      <td data-label="Outstanding">{!j.open_steps && !j.open_requests && !(j.client_questions > 0) ? <span className="muted">None</span>
        : <>{j.open_steps} {j.open_steps === 1 ? 'step' : 'steps'} · {j.open_requests} {j.open_requests === 1 ? 'document' : 'documents'}
          {j.received_requests > 0 && <small> ({j.open_requests - j.received_requests} missing · {j.received_requests} to review)</small>}
          {j.client_questions > 0 && <strong> · {j.client_questions} client {j.client_questions === 1 ? 'question' : 'questions'}</strong>}</>}</td>
      <td><button className="quiet text-action" aria-describedby={`client-${j.id} job-${j.id}`} onClick={() => open(j.id)}>View <span aria-hidden="true">→</span></button></td>
    </tr>)}</tbody>
  </table>;
}
