// Automatic recurring work (WORK-002): approve a rule, preview its schedule,
// pause, skip or claim periods, and see the scheduler's runs.
import { useEffect, useRef, useState } from 'react';
import { api, Empty, Field, Form, when, type Row, type Run, day } from './common';

const STATE: Record<string, string> = { generated: 'created', claimed: 'existing job claimed', skipped: 'skipped', due: 'created at the next run', scheduled: 'scheduled' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function periodMonths(months: number[]) {
  if (months.length === MONTHS.length) return 'Periods start every month.';
  const listSelected = months.length <= MONTHS.length / 2;
  const names = MONTHS.filter((_, i) => months.includes(i + 1) === listSelected);
  const list = new Intl.ListFormat('en').format(names);
  return listSelected ? `Periods start in ${list} only.` : `Periods start every month except ${list}.`;
}

function MonthlyCalendar({ rule, locale }: { rule: Row; locale: string }) {
  const { lead_months: lead, due_days: days } = rule;
  const startDay = new Date(rule.first_period).getUTCDate();
  const starts: string[] = rule.schedule.map((p: Row) => p.periodStart).sort();
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const date = (value: string) => <time dateTime={value} style={{ whiteSpace: 'nowrap' }}>{format.format(new Date(value))}</time>;
  return <>
    <div>{periodMonths(rule.months)} <small>Each starts on day&nbsp;{startDay}{startDay > 28 && ' or the last day if the month is shorter'}.</small></div>
    <div className="row">
      <small>First period starts {date(rule.first_period)}</small>
      <small>{rule.end_period ? <>Start dates through {date(rule.end_period)} (inclusive)</> : 'No end date set'}</small>
    </div>
    <small className="muted">
      {lead ? `Creation is planned ${lead} month${lead === 1 ? '' : 's'} before each period starts.` : 'Creation is planned for the first day of each period.'}
      {!rule.obligation_id && (days ? ` Work is due ${days} day${days === 1 ? '' : 's'} after it ends.` : ' Work is due on the last day of the period.')}
    </small>
    {starts.length ? <>
      <div><strong>{starts.length} {starts.length === 1 ? 'start' : 'starts'} shown</strong> · {date(starts[0])}{starts.length > 1 && <> to {date(starts[starts.length - 1])}</>}</div>
      <ul className="list">{rule.schedule.map((p: Row) => <li key={p.periodStart}>
        <div className="row">
          <div><strong>{p.label}</strong> <small className="muted">· {p.state === 'due' ? 'awaiting creation' : STATE[p.state]}{p.note && ` · ${p.note}`}</small></div>
          <small>Period starts {date(p.periodStart)}</small>
          <small>Planned creation {date(p.createOn)}</small>
          <small>Rule due date {date(p.dueDate)}</small>
        </div>
      </li>)}</ul>
    </> : <p><strong>No periods shown.</strong> {rule.end_period
      ? <>If the next selected start falls after {date(rule.end_period)}, even an active rule has no more starts.</>
      : 'The next selected start may be outside this list.'} A blank list can’t tell you what happened earlier.</p>}
  </>;
}

export function RecurrencePanel({ state, run, tick }: { state: Row; run: Run; tick: number }) {
  const [data, setData] = useState<Row>(), [review, setReview] = useState<Row>();
  const [draft, setDraft] = useState<{ input: Row; schedule: Row[] }>();
  const previewVersion = useRef(0);
  useEffect(() => { api('/rules').then(setData).catch(e => run(async () => { throw e; })); }, [tick]);
  const people: Row[] = state.people;
  return <section className="panel wide">
    <h2>Recurring work</h2>
    <p className="muted">The schedule runs hourly in UTC and creates each period’s job once with fresh document requests. The dates below show the rule’s plan. A job’s current due date can differ.</p>
    {data?.rules.some((r: Row) => r.recurrence === 'monthly') && <p className="muted">
      Monthly rules show up to 12 periods. Count back one month from today (UTC). Before that date, only periods awaiting creation can appear.
      A missing row can’t tell you whether there was a job or a skip. Names and dates can’t confirm a rename or replacement.
    </p>}
    {!data ? <p>Opening rules…</p> : !data.rules.length ? <Empty>No rules yet.</Empty> : data.rules.map((r: Row) => <article key={r.id} id={'rule-' + r.id} className="record">
      <div className="split">
        <strong>{r.client} · {r.template}</strong>
        <small className="muted">{r.status}
          {r.recurrence !== 'monthly' && ` · ${r.lead_months} months ahead · due ${r.due_days} days after period end`}
          {r.budget_minutes && ` · budget ${r.budget_minutes} min`}
          {r.recurrence !== 'monthly' && r.end_period && ` · last period ${r.end_period}`}
        </small>
      </div>
      {r.recurrence === 'monthly' ? <MonthlyCalendar rule={r} locale={state.firm.locale} /> :
        <ul className="list">{r.schedule.map((p: Row) => <li key={p.periodStart}>{p.label} <small className="muted">· {STATE[p.state]}{p.state === 'scheduled' && ` on ${day(p.createOn)}`} · due {day(p.dueDate)}{p.note && ` · ${p.note}`}</small></li>)}</ul>}
      <div className="actions">
        {r.restore_review && r.status === 'paused' ? <button className="quiet" onClick={() => run(async () => setReview(await api(`/rules/${r.id}/activation`)))}>Review schedule before activation</button> : <button className="quiet" onClick={() => run(() => api(`/rules/${r.id}/status`, { status: r.status === 'active' ? 'paused' : 'active' }), r.status === 'active' ? 'Rule paused' : 'Rule resumed; missed periods are created at the next run')}>{r.status === 'active' ? 'Pause' : 'Resume'}</button>}
        {review && review.ruleId === r.id && <section className="notice"><h3>Schedule activation review</h3><p>{review.held.length} periods already held; {review.pending.length} pending through the current horizon. The scheduler creates at most {review.nextRunLimit} per run. Fresh work retains normal review gates and does not send client messages or payments.</p><ul className="list">{review.pending.map((p: Row) => <li key={p.periodStart}>{day(p.periodStart)} · {p.action} · due {day(p.dueDate)}</li>)}</ul><button onClick={() => run(async () => { await api(`/rules/${r.id}/status`, { status:'active', previewToken:review.token }); setReview(undefined); },'Reviewed rule resumed')}>Approve this schedule and resume</button></section>}
        <details><summary>Skip a period</summary><Form label="Skip period" submit={async data => run(() => api(`/rules/${r.id}/skip`, data), 'Period skipped')}>
          <Field label="Period starts" name="periodStart" type="date" /><Field label="Why" name="reason" /></Form></details>
        <details><summary>Claim an existing job</summary><Form label="Claim job" submit={async data => run(() => api(`/rules/${r.id}/claim`, data), 'Job claimed for this rule')}>
          <Field label="Job" name="jobId"><select name="jobId" required>{state.jobs.filter((j: Row) => j.client_id === r.client_id && j.template_id === r.template_id).map((j: Row) => <option key={j.id} value={j.id}>{j.period_label}</option>)}</select></Field></Form></details>
      </div>
    </article>)}
    {data && <button className="quiet" onClick={() => run(() => api('/rules/run', {}), 'Scheduler ran')}>Run now</button>}
    {data && data.runs.length > 0 && <details><summary>Scheduler runs</summary><ul className="list">{data.runs.map((x: Row) => <li key={x.id}>{when(x.finished_at)} · {x.trigger} as of {day(x.as_of)}: {x.created} created, {x.claimed} claimed{JSON.parse(x.held).length > 0 && ` · held: ${JSON.parse(x.held).join('; ')}`}</li>)}</ul></details>}
    {state.clients.length > 0 && state.templates.length > 0 && <details onChange={() => { previewVersion.current++; setDraft(undefined); }}><summary>Approve a rule</summary>
      <Form label="Preview rule" submit={async data => run(async () => {
        const version = ++previewVersion.current;
        setDraft(undefined);
        const input = { ...data, months: data.months || undefined, endPeriod: data.endPeriod || undefined, budgetMinutes: data.budgetMinutes || undefined };
        const { schedule } = await api('/rules/preview', input);
        if (version === previewVersion.current) setDraft({ input, schedule });
      })}>
        <div className="row">
          <Field label="Client" name="clientId"><select name="clientId" required>{state.clients.map((c: Row) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          <Field label="Template" name="templateId"><select name="templateId" required>{state.templates.map((t: Row) => <option key={t.id} value={t.id}>{t.name} ({t.recurrence})</option>)}</select></Field>
        </div>
        <div className="row">
          <Field label="First period starts (a fiscal year starts in its first month)" name="firstPeriod" type="date" />
          <Field label="Last period starts (optional)" name="endPeriod" type="date" required={false} />
          <Field label="Only these months (optional, e.g. 1, 4, 7, 10)" name="months" required={false} />
        </div>
        <div className="row">
          <Field label="Create months ahead" name="leadMonths" type="number" value={3} />
          <Field label="Due, days after the period ends" name="dueDays" type="number" value={20} />
          <Field label="Time budget, minutes (optional)" name="budgetMinutes" type="number" required={false} />
        </div>
        <div className="row">
          <Field label="Where the due-date rule comes from" name="dueNote" required={false} />
          <Field label="Or an obligation ID (calculates each due date)" name="obligationId" required={false} hint="From the client's deadline obligations" />
        </div>
        <div className="row">
          <Field label="Preparer" name="preparerEmail"><select name="preparerEmail" required>{people.map(p => <option key={p.email} value={p.email}>{p.name}</option>)}</select></Field>
          <Field label="Reviewer" name="reviewerEmail"><select name="reviewerEmail" required>{people.filter(p => p.role !== 'preparer').map(p => <option key={p.email} value={p.email}>{p.name}</option>)}</select></Field>
        </div>
      </Form>
      {draft && <section aria-labelledby="rule-preview">
        <h3 id="rule-preview">Schedule preview</h3>
        {draft.schedule.length ? <ul className="list">{draft.schedule.map(period => <li key={period.periodStart}>{period.label} · create {day(period.createOn)} · due {day(period.dueDate)}</li>)}</ul> : <p>No periods in the preview window.</p>}
        <button onClick={() => run(async () => { await api('/rules', draft.input); setDraft(undefined); }, 'Rule approved')}>Approve rule</button>
      </section>}
    </details>}
  </section>;
}
