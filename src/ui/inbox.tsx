import { useEffect, useState } from 'react';
import { api, clock, day, Empty, Field, Form, PageHead, when, type Row, type Run } from './common';
import { DoneCard, LiftedCard, RequestCard, shortWork, workOf } from './inbox-card';
import type { Tab } from './workspace';

type Band = 'look' | 'waiting' | 'done';

/**
 * The home screen: what clients still owe the firm, in three bands of cards
 * (waiting on client, in and needing a look, done this week). A job a reviewer
 * returned is lifted at the head of "needs a look"; the agent's line shows the
 * preparations waiting for approval.
 */
export function Inbox({ state, run, open, go, tick }: { state: Row; run: Run; open: (id: string) => void; go: (t: Tab) => void; tick: number }) {
  const [wall, setWall] = useState<Row>(), [chip, setChip] = useState(''), [doneOpen, setDoneOpen] = useState<boolean>();
  useEffect(() => { api('/inbox').then(setWall).catch(e => run(async () => { throw e; })); }, [tick]);
  useEffect(() => { setDoneOpen(matchMedia('(min-width: 1100px)').matches); }, []);
  const proposals: Row[] = state.proposals;
  const pending = proposals.filter(p => p.status === 'pending' && p.kind === 'reminder');
  const head = <PageHead title="What we're waiting on" mark="waiting"
    eyebrow={wall ? `Requests · ${wall.asked} asked since ${day(wall.monthStart)} · ${day(wall.now)}` : 'Requests'}>
    <AgentLine proposals={proposals} people={state.people} go={go} />
  </PageHead>;
  const queue = <QuestionQueue run={run} open={open} tick={tick} timeZone={state.firm.timeZone} readOnly={state.actor.readOnly} />;
  if (!wall) return <>{head}{queue}<p className="opening">Opening the wall…</p></>;
  const jobs: Row[] = wall.jobs;
  const starter = state.clients.length === 0 && state.templates.length === 1 ? state.templates[0] : null;
  if (!jobs.length) return <>{head}{queue}<div className="wall-empty"><Empty>{state.actor.role === 'preparer'
    ? 'Nothing to chase yet: none of your jobs has a document request open.'
    : starter ? <><strong>{starter.name}</strong> is ready. Add a client to start work and request documents. <button className="quiet" onClick={() => go('Clients & templates')}>Add your first client</button></>
    : <>Nothing to chase yet. Start a job with document requests, then send the client a reminder from the job. <button className="quiet" onClick={() => go('Clients & templates')}>Start a job</button></>}</Empty></div></>;
  const kinds = [...new Set(jobs.map(workOf))].sort((a, b) => jobs.filter(j => workOf(j) === b).length - jobs.filter(j => workOf(j) === a).length);
  const shown = chip ? jobs.filter(j => workOf(j) === chip) : jobs;
  const of = (b: Band) => shown.filter(j => j.band === b);
  const prepared = (j: Row) => pending.some(p => JSON.parse(p.payload).jobId === j.id);
  const preparation = (j: Row) => proposals.find(p => p.status === 'pending' && JSON.parse(p.payload).jobId === j.id);
  const card = (j: Row) => j.returned ? <LiftedCard key={j.id} job={j} preparation={preparation(j)} run={run} open={open} />
    : <RequestCard key={j.id} job={j} tone={j.band === 'look' ? 'marigold' : 'lilac'} prepared={prepared(j)} run={run} open={open} />;
  const look = of('look').sort((a, b) => Number(!!b.returned) - Number(!!a.returned)), waiting = of('waiting'), done = of('done').sort((a, b) => String(b.done_at).localeCompare(String(a.done_at)));
  return <>
    {head}
    {queue}
    <div className="chips" role="group" aria-label="Filter by work type">
      <button aria-pressed={!chip} onClick={() => setChip('')}>All work</button>
      {kinds.map(k => <button key={k} title={k} aria-pressed={chip === k} onClick={() => setChip(chip === k ? '' : k)}>{shortWork(k)}</button>)}
    </div>
    <div className="wall">
      <section className="band band-look" aria-labelledby="band-look">
        <h2 id="band-look">In · needs a look · {look.length}</h2>
        {look.length ? <div className="band-cards">{look.map(card)}</div> : <p className="band-empty">Nothing in to check.</p>}
      </section>
      <section className="band band-waiting" aria-labelledby="band-waiting">
        <h2 id="band-waiting">Waiting on client · {waiting.length}</h2>
        {waiting.length ? <div className="band-cards">{waiting.map(card)}</div> : <p className="band-empty">No client owes a document right now.</p>}
      </section>
      <section className="band band-done" aria-labelledby="band-done">
        <h2 id="band-done"><span>Done this week · {done.length} <span className="tick" aria-hidden="true">✓</span></span>
          <button className="fold" aria-expanded={!!doneOpen} aria-controls="done-stack" aria-label={doneOpen ? 'Collapse done this week' : 'Show done this week'} onClick={() => setDoneOpen(!doneOpen)}><svg viewBox="0 0 20 20" aria-hidden="true"><path d={doneOpen ? 'M4 7l6 6 6-6' : 'M7 4l6 6-6 6'} /></svg></button></h2>
        <div id="done-stack" className={`done-stack${doneOpen ? '' : ' folded'}`}>
          {done.length ? done.map(j => <DoneCard key={j.id} job={j} open={open} />) : <p className="band-empty">Nothing finished in the last seven days.</p>}
        </div>
        {!doneOpen && done.length > 0 && <button className="quiet unfold" onClick={() => setDoneOpen(true)}>Show all {done.length}</button>}
      </section>
    </div>
  </>;
}

function QuestionQueue({ run, open, tick, timeZone, readOnly }: {
  run: Run; open: (id: string) => void; tick: number; timeZone: string; readOnly: boolean;
}) {
  const [queue, setQueue] = useState<Row>(), [error, setError] = useState('');
  useEffect(() => {
    let retired = false, request = 0, timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      clearTimeout(timer);
      const current = ++request;
      try {
        const result = await api('/inbox/questions');
        if (retired || request !== current) return;
        setQueue(result);
        setError('');
        const next = result.snoozed[0]?.snoozed_until;
        const delay = next ? Date.parse(next) - Date.parse(result.at) : 60_000;
        timer = setTimeout(load, Math.min(delay, 60_000));
      } catch (e) {
        if (retired || request !== current) return;
        setQueue(undefined);
        setError((e as Error).message);
        timer = setTimeout(load, 60_000);
      }
    };
    void load();
    window.addEventListener('focus', load);
    return () => { retired = true; clearTimeout(timer); window.removeEventListener('focus', load); };
  }, [tick]);
  const card = (q: Row) => <QuestionCard key={q.id} question={q} run={run} open={open} timeZone={timeZone} readOnly={readOnly} />;
  // With nothing ready or snoozed the queue is one quiet line, not a full card.
  const quiet = !error && (!queue || (!queue.ready.length && !queue.snoozed.length));
  return <section className={quiet ? 'panel questions questions-quiet' : 'panel questions'} aria-labelledby="client-question-queue">
    <h2 id="client-question-queue">My client questions{queue && ` · ${queue.ready.length} ready`}</h2>
    {error && <p role="alert">{error}</p>}
    {queue && <>
      {queue.ready.length ? queue.ready.map(card) : <p className="muted">No client questions are ready.</p>}
      {queue.snoozed.length > 0 && <details>
        <summary>Snoozed · {queue.snoozed.length}</summary>
        {queue.snoozed.map(card)}
      </details>}
    </>}
  </section>;
}

function QuestionCard({ question: q, run, open, timeZone, readOnly }: {
  question: Row; run: Run; open: (id: string) => void; timeZone: string; readOnly: boolean;
}) {
  const [form, setForm] = useState<'handoff' | 'snooze'>();
  const act = (data: Row, message: string) => run(async () => {
    await api(`/jobs/${q.job_id}/portal/questions/${q.id}/triage`, data);
    setForm(undefined);
  }, message);
  return <article className="record">
    <h3>{q.client_name} · {q.title} · {q.period_label}</h3>
    <p>{q.body}</p>
    <p className="muted">{q.snoozed_until ? `Snoozed until ${when(q.snoozed_until)}` : when(q.created_at)}</p>
    {q.handoff_note && <p><strong>Handoff note</strong><br />{q.handoff_note}</p>}
    <div className="row">
      <button className="quiet" onClick={() => open(q.job_id)}>Open job</button>
      {!readOnly && <>
        {q.recipients.length > 0 && <button className="quiet" aria-expanded={form === 'handoff'} onClick={() => setForm(form === 'handoff' ? undefined : 'handoff')}>Hand off</button>}
        <button className="quiet" aria-expanded={form === 'snooze'} onClick={() => setForm(form === 'snooze' ? undefined : 'snooze')}>Snooze</button>
        <button className="quiet" onClick={() => act({ action: 'done' }, 'Question marked done in your Inbox')}>Mark done</button>
      </>}
    </div>
    {form === 'handoff' && <Form label="Send handoff" submit={data => act({ action: 'handoff', ...data }, 'Question handed off')}>
      <Field label="New owner" name="owner"><select name="owner" required defaultValue="">
        <option value="" disabled>Choose a colleague</option>
        {q.recipients.map((person: Row) => <option key={person.email} value={person.email}>{person.name || person.email}</option>)}
      </select></Field>
      <Field label="Handoff note" name="note"><textarea name="note" required maxLength={1000} rows={2} /></Field>
    </Form>}
    {form === 'snooze' && <Form label="Save snooze" submit={data => act({ action: 'snooze', ...data }, 'Question snoozed')}>
      <Field label="Snooze until" name="until" type="datetime-local" hint={`Firm time · ${timeZone}`} />
    </Form>}
  </article>;
}

/** The agent's place: preparations waiting for this person, and the last one they approved. */
function AgentLine({ proposals, people, go }: { proposals: Row[]; people: Row[]; go: (t: Tab) => void }) {
  const name = (email: string) => people.find(p => p.email === email)?.name?.split(' ')[0] || email;
  const pending = proposals.filter(p => p.status === 'pending'), approved = proposals.filter(p => p.status === 'approved').sort((a, b) => b.decided_at.localeCompare(a.decided_at))[0];
  const latest = pending[0];
  return <div className="agent-line">
    <img src="/brand/tile.svg" alt="" width="40" height="40" />
    <p>{latest ? <><b>Agent {clock(latest.created_at)}:</b> {pending.length} {pending.length === 1 ? 'preparation' : 'preparations'} waiting for your approval</>
      : <><b>Agent:</b> nothing waiting for your approval</>}
      {approved && <> · {name(approved.decided_by)} approved {day(approved.decided_at) === day(new Date().toISOString()) ? clock(approved.decided_at) : day(approved.decided_at)} <span className="ok" aria-label="approved">✓</span></>}
      {' '}<button className="link" onClick={() => go('Preparations')}>{pending.length ? 'Review' : 'Preparations'}</button></p>
  </div>;
}
