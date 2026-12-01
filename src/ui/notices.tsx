import { useEffect, useState } from 'react';
import { api, day, Empty, ExportLink, Field, Form, readFile, Status, today, when, type Row, type Run } from './common';

const KINDS: Record<string, string> = { research: 'Research', client_question: 'Client question', agency_contact: 'Agency contact', response_submitted: 'Response submitted', follow_up: 'Follow-up', transcript: 'Transcript', receipt: 'Receipt', note: 'Note' };
const fileOf = async (form: HTMLFormElement) => { const f = (form.elements.namedItem('file') as HTMLInputElement | null)?.files?.[0]; return f ? { file: await readFile(f) } : {}; };

/** Open a tax notice (DUE-002) from a document already filed on the job. */
export function OpenNotice({ fileId, people, run }: { fileId: string; people: Row[]; run: Run }) {
  return <details><summary>Open as a tax notice</summary>
    <Form label="Open notice" submit={async data => run(() => api('/notices', { ...data, fileId }), 'Notice opened; verify its response date against the notice')}>
      <div className="row"><Field label="Agency" name="agency" value="IRS" /><Field label="Level" name="jurisdiction"><select name="jurisdiction"><option value="federal">Federal</option><option value="state">State</option></select></Field></div>
      <div className="row"><Field label="Notice type" name="noticeType" value="CP2000" /><Field label="Tax period" name="taxPeriod" /></div>
      <div className="row"><Field label="Notice date" name="noticeDate" type="date" /><Field label="Respond by" name="responseDue" type="date" /></div>
      <Field label="Assigned practitioner" name="assigneeEmail"><select name="assigneeEmail">{people.map(p => <option key={p.email} value={p.email}>{p.name} ({p.role})</option>)}</select></Field>
      <Field label="Authorization on file (for example Form 2848, CAF number)" name="authorization" required={false} />
      <Field label="Resolution plan" name="plan" required={false}><textarea name="plan" rows={2} /></Field>
    </Form>
  </details>;
}

function NoticeResponse({ notice, actor, events, run, tick }: { notice: Row; actor: Row; events: Row[]; run: Run; tick: number }) {
  const [response, setResponse] = useState<Row>();
  const [error, setError] = useState('');
  const path = `/notices/${notice.id}/responses`;
  useEffect(() => {
    let active = true;
    api(path).then(value => {
      if (active) { setResponse(value); setError(''); }
    }).catch(e => {
      if (active) { setResponse(undefined); setError(e.message); }
    });
    return () => { active = false; };
  }, [path, tick]);
  const latest = response?.latest, approved = response?.approved;
  const files: Row[] = response?.evidenceOptions ?? [];
  const canDraft = notice.status === 'open' && !actor.readOnly && notice.assignee_email === actor.email;
  const canApprove = notice.status === 'open' && !actor.readOnly && actor.role !== 'preparer' && latest?.drafted_by !== actor.email;
  const submission = approved && events.findLast(e => e.kind === 'response_submitted' && e.at >= approved.approved_at);
  const submissionEvidence = submission?.result === 'accepted' && events.some(e => e.at >= approved.approved_at && e.file_sha256
    && (e.kind === 'receipt' || (e.kind === 'response_submitted' && e.result === 'accepted')));
  return <details>
    <summary>Response letter and packet</summary>
    {!response ? <p>{error || 'Loading response…'}</p> : <div className="stack">
      {approved && <>
        <p>Version {approved.version} approved by {approved.approved_by} {when(approved.approved_at)}</p>
        {approved.canRead ? <div className="actions">
          <ExportLink className="button" href={`/api/blotter${path}/${approved.id}/letter`}>Download printable letter (PDF)</ExportLink>
          <ExportLink className="button" href={`/api/blotter${path}/${approved.id}/packet`}>Download manual e-file packet (ZIP)</ExportLink>
        </div> : <p>Access to all selected supporting files is required to download this version.</p>}
        {notice.status === 'open' && <p className="muted">
          {submission ? `Recorded submission: ${submission.result}. ` : ''}
          {!submissionEvidence && 'Awaiting submission evidence. '}
          {submission ? 'Update the result or attach a receipt under Record work.' : 'Submit manually, then record the result and evidence under Record work.'}
        </p>}
      </>}
      {latest && !latest.approved_at && <div>
        <p>Version {latest.version} awaits approval.</p>
        {latest.canRead ? <details><summary>Review draft and supporting evidence</summary>
          <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{latest.letter}</p>
          {latest.evidence.length > 0 && <ul>{latest.evidence.map((id: string) => {
            const file = files.find(f => f.id === id);
            return <li key={id}><a href={`/api/blotter/notices/${notice.id}/events/${id}/file`}>{file?.file_name}</a></li>;
          })}</ul>}
          {canApprove && <Form label={`Approve version ${latest.version}`}
            submit={async () => run(() => api(`${path}/${latest.id}/approve`, {}), 'Response approved')}>{null}</Form>}
        </details> : <p>Access to all selected supporting files is required to review this draft.</p>}
      </div>}
      {canDraft && <Form key={`${latest?.id ?? 'new'}-${latest?.canRead}`} label="Save response draft" submit={async (data, form) => run(
        () => api(path, { letter: data.letter, evidence: new FormData(form).getAll('evidence'), previousId: latest?.id ?? null }), 'Response draft saved')}>
        <Field label="Response letter" name="letter" hint="Enter the full letter, including the address, notice reference and sign-off.">
          <textarea name="letter" rows={8} maxLength={8000} required defaultValue={latest?.letter ?? ''} />
        </Field>
        <fieldset>
          <legend>Supporting evidence</legend>
          <p className="muted">Select up to ten files. Add supporting files to the notice under Record work.</p>
          {files.map(file => <label key={file.id} className="check">
            <input type="checkbox" name="evidence" value={file.id} defaultChecked={latest?.evidence.includes(file.id)} />
            {file.file_name}
          </label>)}
        </fieldset>
      </Form>}
      {!latest && !canDraft && <p>The assigned practitioner can save a draft for review here.</p>}
    </div>}
  </details>;
}

function NoticeDetail({ id, actor, run, tick }: { id: string; actor: Row; run: Run; tick: number }) {
  const [d, setD] = useState<Row>();
  useEffect(() => { api('/notices/' + id).then(setD).catch(e => run(async () => { throw e; })); }, [id, tick]);
  if (!d) return <p>Opening notice…</p>;
  const n = d.notice, canEdit = n.status === 'open' && !actor.readOnly, withFiles = d.events.filter((e: Row) => e.file_sha256);
  return <div className="stack">
    <p className="muted">{d.client.name} · {n.agency} {n.notice_type} · {n.tax_period} · notice dated {day(n.notice_date)}
      {d.source ? ` · source ${d.source.name} (${d.source.channel === 'portal' ? 'client upload' : d.source.uploaded_by})` : ' · source file unavailable'}</p>
    <p>Respond by <strong>{day(n.response_due)}</strong> {n.due_verified_at ? <small className="muted">verified by {n.due_verified_by} {when(n.due_verified_at)}</small> : <small className="error">not verified against the notice yet</small>}</p>
    <p className="muted">Assigned to {n.assignee_email} · authorization: {n.authorization || 'none recorded'}{n.plan && ` · plan: ${n.plan}`}</p>
    {n.status === 'closed' && <p className="notice">Closed {n.outcome === 'resolved' ? 'as resolved' : 'as a documented exception'} by {n.closed_by} {when(n.closed_at)}: {n.outcome_note}</p>}
    <ol>{d.events.map((e: Row) => <li key={e.id}><strong>{KINDS[e.kind]}</strong>{e.result && ` (${e.result})`}{e.follow_up_on && ` on ${day(e.follow_up_on)}`}: {e.note}
      {e.file_name && <> · <a href={`/api/blotter/notices/${n.id}/events/${e.id}/file`}>{e.file_name}</a></>} <small className="muted">{e.by_email} {when(e.at)}</small></li>)}</ol>
    {(actor.role !== 'preparer' || n.assignee_email === actor.email) && <NoticeResponse notice={n} actor={actor} events={d.events} run={run} tick={tick} />}
    {canEdit && <>
      <details><summary>Verify the response date</summary>
        <Form label="Record verified date" submit={async data => run(() => api(`/notices/${n.id}/deadline`, data), 'Response date verified')}><Field label="Respond by, as printed on the notice" name="responseDue" type="date" value={n.response_due} /></Form>
      </details>
      <details><summary>Record work</summary>
        <Form label="Add to timeline" submit={async (data, form) => run(async () => { await api(`/notices/${n.id}/events`, { ...data, ...await fileOf(form) }); form.reset(); }, 'Recorded')}>
          <div className="row"><Field label="What happened" name="kind"><select name="kind">{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Response result" name="result"><select name="result"><option value="pending">Pending</option><option value="accepted">Accepted</option><option value="failed">Failed</option></select></Field>
            <Field label="Follow up on" name="followUpOn" type="date" value={today()} /></div>
          <Field label="Note" name="note"><textarea name="note" rows={2} required /></Field>
          <Field label="Tax form for agency contact" name="taxForm" required={false} hint="Required for agency contact; checked with the notice year against a recorded authorization." />
          <Field label="File (transcript, receipt or correspondence)" name="file" required={false}><input name="file" type="file" /></Field>
        </Form>
      </details>
      {(actor.role !== 'preparer' || n.assignee_email === actor.email) && <details><summary>Close the notice</summary>
        <Form label="Close notice" submit={async data => run(() => api(`/notices/${n.id}/close`, data), 'Notice closed')}>
          <Field label="Outcome" name="outcome"><select name="outcome"><option value="resolved">Resolved (acknowledged)</option><option value="exception">Documented exception</option></select></Field>
          <Field label="Evidence (for resolved)" name="evidenceEventId"><select name="evidenceEventId"><option value="">—</option>{withFiles.map((e: Row) => <option key={e.id} value={e.id}>{KINDS[e.kind]}: {e.file_name}</option>)}</select></Field>
          <Field label="Outcome note" name="note"><textarea name="note" rows={2} required /></Field>
        </Form>
      </details>}
    </>}
  </div>;
}

/** Notices list: open first, by response date, with the next follow-up. Blotter tracks the work; it gives no tax advice. */
export function Notices({ actor, run, tick }: { actor: Row; run: Run; tick: number }) {
  const [list, setList] = useState<Row[]>(), [open, setOpen] = useState('');
  useEffect(()=>{setOpen(new URLSearchParams(window.location.search).get('notice')??'');},[]);
  useEffect(() => { api('/notices').then(setList).catch(e => run(async () => { throw e; })); }, [tick]);
  useEffect(()=>{if(list && window.location.hash.startsWith('#notice-'))document.getElementById(window.location.hash.slice(1))?.scrollIntoView();},[Boolean(list)]);
  if (!list) return null;
  return <section className="panel">
    <h2>Tax notices</h2>
    <p className="muted">Open a notice from a client document on a job. Blotter tracks deadlines, work and evidence; it does not give tax advice.</p>
    {!list.length ? <Empty>No notices.</Empty> : <ul className="list">{list.map(n => <li id={`notice-${n.id}`} key={n.id}>
      <button className="quiet text-action" onClick={() => setOpen(open === n.id ? '' : n.id)}>{n.client} · {n.agency} {n.notice_type} {n.tax_period}</button> <Status value={n.status} />
      <small className="muted"> respond by {day(n.response_due)}{!n.due_verified_at && ' (unverified)'} · {n.assignee_email}{n.next_follow_up && ` · follow up ${day(n.next_follow_up)}`}</small>
      {open === n.id && <NoticeDetail id={n.id} actor={actor} run={run} tick={tick} />}
    </li>)}</ul>}
  </section>;
}
