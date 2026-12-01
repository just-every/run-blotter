import { useEffect, useState } from 'react';
import { api, day, Field, Form, money, readFile, when, type Row, type Run } from './common';
import { useT } from './i18n';

export function TransactionQuestions({ detail, actor, run, tick }: { detail: Row; actor: Row; run: Run; tick: number }) {
  const { job, contacts = [] } = detail;
  const path = `/jobs/${job.id}/readiness/transactions`;
  const [view, setView] = useState<Row>(), [error, setError] = useState('');
  const [link, setLink] = useState<Row>();
  useEffect(() => {
    let active = true;
    api(path).then(result => { if (active) { setView(result); setError(''); } })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [path, tick]);
  const prepare = !actor.readOnly && (actor.role === 'owner' || actor.email === job.preparer_email);
  const review = !actor.readOnly && job.status === 'review' && !job.reviewed_at &&
    (actor.role === 'owner' || actor.email === job.reviewer_email);
  const recipients = contacts.filter((c: Row) => c.active && c.authorized && c.portal && c.request_consent && c.email_consent);
  return <section className="panel" aria-labelledby="transaction-questions-heading">
    <h2 id="transaction-questions-heading">Transaction questions</h2>
    {error && <p className="error" role="alert">{error}</p>}
    {!view && !error && <p>Loading transaction questions…</p>}
    {view?.outstanding && <p className="notice">Outstanding transaction questions block sign-off.</p>}
    {prepare && job.status === 'open' && view && (view.statements.length ? <details>
      <summary>Record a statement transaction</summary>
      <Form label="Save question draft" submit={(data, form) => run(async () => {
        await api(path, { ...data, amountCents: Math.round(Number(data.amount) * 100) });
        form.reset();
      }, 'Transaction question drafted')}>
        <Field label="Statement file" name="statementId"><select name="statementId" required>
          {view.statements.map((file: Row) => <option key={file.id} value={file.id}>{file.label} · {file.name}</option>)}
        </select></Field>
        <Field label="Statement line reference" name="lineRef" hint="Use a transaction ID or a page and line number." />
        <Field label="Transaction date" name="postedOn" type="date" />
        <Field label="Transaction description" name="description" />
        <Field label="Transaction amount" name="amount"><input name="amount" type="number" step="0.01" required /></Field>
        <Field label="Currency" name="currency"><select name="currency" defaultValue={job.currency ?? 'USD'}><option>USD</option><option>AUD</option></select></Field>
        <Field label="Question to ask the client" name="question"><textarea name="question" rows={2} maxLength={2000} required /></Field>
      </Form>
    </details> : <p className="muted">Add a statement to the job’s client documents to record a transaction.</p>)}
    {view?.questions.map((q: Row) => {
      const latest = q.rounds.at(-1);
      const withdrawn = q.status === 'declined' && !!latest;
      const decision = (data: Row) => run(() => api(`${path}/${q.id}/decide`, { ...data, roundId: latest?.id }), 'Transaction decision recorded');
      return <article key={q.id} className="record">
        <h3>{q.description ?? 'Erased transaction'} · {money(q.amount_cents, q.currency)}</h3>
        <p>{day(q.posted_on)}{q.line_ref && <> · Line {q.line_ref}</>} · {q.statement_erased_at ? 'Statement erased' : <a href={`/api/blotter/files/${q.statement_id}`}>{q.statement_name}</a>}</p>
        <p className="muted">{q.status === 'draft' ? 'Draft' : q.status === 'resolved' ? 'Resolved' : withdrawn ? 'Withdrawn' : q.status === 'declined' ? 'Declined' : !q.source_available ? 'Statement unavailable' : latest?.answered_at ? 'Ready for reviewer judgment' : 'Waiting for client evidence'}</p>
        {(q.status === 'draft' || q.status === 'declined') && q.draft && <p>{q.draft}</p>}
        {q.declined_by && <p>{withdrawn ? 'Withdrawn' : 'Declined'} by {q.declined_by} · {when(q.declined_at)}{q.decline_note && <> · {q.decline_note}</>}</p>}
        {prepare && q.status === 'draft' && job.status !== 'signed_off' && <>
          <Form label="Approve for client portal" disabled={!recipients.length || !q.portal_source_available} submit={data => decision({ ...data, decision: 'approve' })}>
            <Field label="Client recipient" name="contactId"><select name="contactId" defaultValue={recipients.length === 1 ? recipients[0].id : ''} required>
              <option value="" disabled>Choose an authorized contact</option>
              {recipients.map((c: Row) => <option key={c.id} value={c.id}>{c.name} · {c.email}</option>)}
            </select></Field>
          </Form>
          <details><summary>Decline draft</summary>
            <Form label="Decline question" submit={data => decision({ ...data, decision: 'decline' })}>
              <Field label="Reason for declining" name="note" />
            </Form>
          </details>
        </>}
        {q.rounds.length > 0 && <ol className="list">{q.rounds.map((r: Row) => <li key={r.id}>
          <p><strong>{r.ordinal === 1 ? 'Question' : 'Follow-up'}</strong> · {r.sent_by} · {when(r.sent_at)}</p>
          {r.prompt && <p>{r.prompt}</p>}
          {r.answered_at && <p><strong>Client answer</strong> · {when(r.answered_at)}{r.answer && <><br />{r.answer}</>}</p>}
          {r.receipt_available ? <p><a href={`/api/blotter${path}/receipts/${r.id}`}>Download {r.receipt_name}</a></p> : r.receipt_sha256 && <p>Receipt erased</p>}
          {r.decision && <p><strong>{r.decision === 'more' ? 'More evidence requested' : 'Resolved'}</strong> by {r.decided_by} · {when(r.decided_at)}{r.decision_note && <><br />{r.decision_note}</>}</p>}
        </li>)}</ol>}
        {(prepare || (review && latest?.ordinal > 1)) && q.status === 'waiting' && q.portal_source_available && latest && !latest.answered_at && <details>
          <summary>Share a new client link</summary>
          <p>Share this link only with {recipients.find((c: Row) => c.id === latest.contact_id)?.name ?? 'the authorized recipient'}. A new link replaces their previous link for this job.</p>
          <button disabled={!recipients.some((c: Row) => c.id === latest.contact_id)} onClick={() => run(async () => {
            setLink({ ...await api(`${path}/${q.id}/link`, {}), questionId: q.id });
          }, 'Client link created')}>Create client link</button>
          {link?.questionId === q.id && <Field label="Client portal link" name="portalUrl">
            <input name="portalUrl" readOnly value={link!.portalUrl} onFocus={event => event.currentTarget.select()} />
          </Field>}
        </details>}
        {review && q.status === 'waiting' && latest && (!latest.answered_at || !q.source_available) && <details>
          <summary>Withdraw question</summary>
          <p>Record why this question should be removed from the portal and from the sign-off requirements.</p>
          <Form label="Confirm withdrawal" submit={data => decision({ ...data, decision: 'withdraw' })}>
            <Field label="Reason for withdrawing" name="note"><textarea name="note" rows={2} maxLength={2000} required /></Field>
          </Form>
        </details>}
        {review && q.status === 'waiting' && q.source_available && latest?.receipt_available && !latest.decision && <>
          <Form label="Resolve transaction question" submit={data => decision({ ...data, decision: 'resolve' })}>
            <Field label="Transaction review note" name="note" />
          </Form>
          {q.portal_source_available && <details><summary>Request more evidence</summary>
            <Form label="Send follow-up question" disabled={!recipients.length} submit={data => decision({ ...data, decision: 'more' })}>
              <Field label="What should the client send?" name="note"><textarea name="note" rows={2} maxLength={2000} required /></Field>
              <Field label="Client recipient" name="contactId"><select name="contactId" defaultValue={recipients.some((c: Row) => c.id === latest.contact_id) ? latest.contact_id : ''} required>
                <option value="" disabled>Choose an authorized contact</option>
                {recipients.map((c: Row) => <option key={c.id} value={c.id}>{c.name} · {c.email}</option>)}
              </select></Field>
            </Form>
          </details>}
        </>}
      </article>;
    })}
  </section>;
}

export function PortalTransactionQuestions({ questions, path, busy, act, reload }: {
  questions: Row[]; path: string; busy: boolean; act: (work: () => Promise<string>) => Promise<void>; reload: () => Promise<void>;
}) {
  const t = useT();
  if (!questions.length) return null;
  return <section className="panel" aria-labelledby="portal-transaction-questions">
    <h2 id="portal-transaction-questions">{t('transaction.title')}</h2>
    {questions.map(q => <article key={q.id} className="record">
      <h3>{q.description} · {money(q.amount_cents, q.currency)}</h3>
      <p>{day(q.posted_on)} · {t('transaction.line', { line: q.line_ref })}</p>
      <p>{q.prompt}</p>
      {q.answered_at ? <p>{q.answer} · {t('transaction.received', { receipt: q.receipt_name })}</p> :
        <Form label={t('transaction.send')} disabled={busy} submit={data => act(async () => {
          const file: File = data.receipt;
          if (!file?.size || file.size > 1_048_576) throw new Error(t('transaction.size'));
          const response = await fetch(`${path}/transaction-questions/${q.id}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ answer: data.answer, receipt: await readFile(file) }),
          });
          if (!response.ok) {
            const failure = await response.json() as Row;
            throw new Error(failure.error ?? t('messages.failed'));
          }
          await reload();
          return t('transaction.sent');
        })}>
          <Field label={t('transaction.answer')} name="answer"><textarea name="answer" rows={2} required maxLength={2000} disabled={busy} /></Field>
          <Field label={t('transaction.receipt')} name="receipt"><input name="receipt" type="file" required disabled={busy} /></Field>
        </Form>}
    </article>)}
  </section>;
}
