import { StaffSignatures } from './signatures';
import { Blotter, Empty, Status, type Row, type Run, api, day, who } from './common';
import { JobDetail } from './job';
import { ReassignBulk } from './bulk';
import { MyTimesheet } from './timesheet';
import { CalendarConsent, SuggestedTime, MailSuggestionSettings } from './suggestions';
import { MyAlerts } from './discussions';
import { MyWeek } from './plan';
import { Calendar } from './calendar';
import { Notices } from './notices';
import { useEffect, useState } from 'react';
import { AssigneeAndDueFilters } from './filters';
import { Board, statusLabel } from './statuses';

export function Jobs({ state, jobId, open, run, tick }: { state: Row; jobId: string; open: (id: string) => void; run: Run; tick: number }) {
  if (jobId) return <JobDetail jobId={jobId} actor={state.actor} people={state.people} back={() => open('')} open={open} run={run} tick={tick} />;
  if (!state.jobs.length) return <><Blotter className="empty-sheet"><Empty>{state.actor.role === 'preparer' ? 'No jobs are assigned to you yet.' : 'No jobs yet. Add a client and a template under Clients & templates, then start a job.'}</Empty></Blotter><section className="panel"><h2>Suggested time</h2><MailSuggestionSettings run={run} tick={tick} /></section></>;
  return <JobList state={state} open={open} run={run} tick={tick} />;
}

function JobList({ state, open, run, tick }: { state: Row; open: (id: string) => void; run: Run; tick: number }) {
  const [view, setView] = useState<'list' | 'board' | 'calendar'>('list');
  return <><Blotter><section className="panel jobs-panel">
    <div className="row">
      <button className="quiet" aria-pressed={view === 'board'} onClick={() => setView(view === 'board' ? 'list' : 'board')}>{view === 'board' ? 'Show list' : 'Show board'}</button>
      <button className="quiet" aria-pressed={view === 'calendar'} onClick={() => setView(view === 'calendar' ? 'list' : 'calendar')}>{view === 'calendar' ? 'Show list' : 'Show calendar'}</button>
    </div>
    {view === 'board' ? <Board state={state} open={open} run={run} tick={tick} /> : view === 'calendar' ? <Calendar state={state} open={open} run={run} tick={tick} /> : <JobQueue state={state} open={open} tick={tick} />}
    {state.actor.role !== 'preparer' && !state.actor.accessScoped && !state.actor.readOnly && <details><summary>Reassign or reschedule in bulk</summary><ReassignBulk state={state} run={run} /></details>}
  </section></Blotter><MyWeek state={state} open={open} run={run} tick={tick} />{!state.actor.accessScoped&&<Notices actor={state.actor} run={run} tick={tick} />}<StaffSignatures run={run} tick={tick} /><MyAlerts tick={tick} open={open} />{!state.actor.accessScoped&&<><MyTimesheet actor={state.actor} people={state.people} run={run} tick={tick} /><SuggestedTime run={run} tick={tick} open={open} /></>}{state.actor.accessScoped && <section className="panel"><h2>Suggested time</h2><MailSuggestionSettings run={run} tick={tick} /><CalendarConsent run={run} tick={tick} /></section>}</>;
}

const clearFilters = { assignee: '', dueFrom: '', dueTo: '' };

function JobQueue({ state, open, tick }: { state: Row; open: (id: string) => void; tick: number }) {
  const [filter, setFilter] = useState<Row>(clearFilters);
  const [jobs, setJobs] = useState<Row[]>();
  const [error, setError] = useState('');
  const query = new URLSearchParams(Object.entries(filter).filter(([, value]) => value)).toString();
  useEffect(() => {
    let current = true;
    setJobs(undefined);
    setError('');
    api('/queue' + (query ? '?' + query : '')).then(rows => {
      if (current) setJobs(rows);
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [query, tick]);

  const people = [...state.people, state.actor];
  const assigned = new Set<string>(state.jobs.flatMap((j: Row) =>
    [j.preparer_email, j.reviewer_email, j.manager_email, j.partner_email].filter(Boolean)));
  const assignees = [...assigned].map(email => ({ email, name: who(people, email) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return <>
    <div className="row filters">
      <AssigneeAndDueFilters people={assignees} filter={filter} set={setFilter} />
      {query && <button className="quiet" onClick={() => setFilter(clearFilters)}>Clear filters</button>}
    </div>
    {error ? <p className="error" role="alert">{error}</p>
      : !jobs ? <p role="status">Loading jobs…</p>
      : !jobs.length ? <Empty>{query ? 'No jobs match these filters.' : 'No jobs to show.'}</Empty>
      : <table className="table" aria-label="Jobs queue">
      <thead><tr><th>Due</th><th>Client</th><th>Job</th><th>Preparer</th><th>Reviewer</th><th>Status</th><th>Outstanding</th><th><span className="sr-only">Open</span></th></tr></thead>
      <tbody>{jobs.map(j => <tr key={j.id}>
        <td data-label="Due">{day(j.due_date)}</td>
        <td data-label="Client">{j.client_name}</td>
        <td data-label="Job">{j.title} · {j.period_label}</td>
        <td data-label="Preparer">{who(people, j.preparer_email)}</td>
        <td data-label="Reviewer">{who(people, j.reviewer_email)}</td>
        <td data-label="Status"><Status value={j.status} /> <small className="muted">{j.work_type} · {statusLabel(state.statusModel, j.stage, j.sub_status)}</small></td>
        <td data-label="Outstanding">{j.open_steps} {j.open_steps === 1 ? 'step' : 'steps'} · {j.open_requests} {j.open_requests === 1 ? 'document' : 'documents'}{j.client_questions > 0 && <strong> · {j.client_questions} client {j.client_questions === 1 ? 'question' : 'questions'}</strong>}</td>
        <td><button className="quiet text-action" onClick={() => open(j.id)}>Open <span aria-hidden="true">→</span></button></td>
      </tr>)}</tbody>
    </table>}
  </>;
}
