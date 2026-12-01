import { useEffect, useState } from 'react';
import { api, Empty, Field, Form, MessageText, Status, when, type Row, type Run } from './common';

const BATCHES = '/bulk-messages';
const ROLES = ['primary', 'billing', 'tax', 'bookkeeping'];

export function BulkNotices({ workTypes, run, tick }: { workTypes: Row[]; run: Run; tick: number }) {
  const [templates, setTemplates] = useState<Row[]>([]), [batches, setBatches] = useState<Row[]>([]);
  const [detail, setDetail] = useState<Row>(), [exclusions, setExclusions] = useState<Row[]>([]);
  useEffect(() => {
    let current = true;
    Promise.all([api('/messages/templates'), api(BATCHES)]).then(([library, history]) => {
      if (current) {
        setTemplates(library.templates.filter((t: Row) => t.message_class === 'engagement'));
        setBatches(history.batches.filter((b: Row) => b.channel === 'portal'));
      }
    }).catch(e => { if (current) void run(async () => { throw e; }); });
    return () => { current = false; };
  }, [tick]);
  const clear = () => { setDetail(undefined); setExclusions([]); };
  const preview = async (data: Row) => run(async () => {
    clear();
    try {
      setDetail(await api(`${BATCHES}/preview`, { ...data, channel: 'portal', class: 'engagement', idempotencyKey: crypto.randomUUID() }));
    } catch (error) {
      setExclusions((error as { exclusions?: Row[] }).exclusions ?? []);
      throw error;
    }
  }, 'Portal notice preview ready');
  const schedule = async ({ id, fingerprint }: Row, data: Row) => run(async () => {
    const sendAt = data.sendAt ? new Date(data.sendAt).toISOString() : undefined;
    setDetail(await api(`${BATCHES}/${id}/schedule`, { fingerprint, sendAt }));
  }, 'Portal notices scheduled');
  return <section className="panel wide" aria-labelledby="bulk-notices">
    <h2 id="bulk-notices">Bulk portal notices</h2>
    <p className="muted">Schedule an engagement notice for eligible contacts in their signed-in inbox.</p>
    {templates.length ? <Form label="Preview portal notices" submit={preview}>
      <div onChange={clear}>
        <div className="row">
          <Field label="Engagement message template" name="templateId"><select name="templateId" required defaultValue="">
            <option value="">Choose a template</option>
            {templates.map(t => <option key={t.id} value={t.id}>{t.name} ({t.scope === 'firm' ? 'firm' : 'personal'})</option>)}
          </select></Field>
          <Field label="Contact role" name="role"><select name="role">{ROLES.map(role => <option key={role}>{role}</option>)}</select></Field>
        </div>
        <div className="row">
          <Field label="Work type" name="workTypeId"><select name="workTypeId"><option value="">Any work type</option>{workTypes.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></Field>
          <Field label="Client tag" name="tag" required={false}><input name="tag" maxLength={60} /></Field>
          <Field label="Entity type" name="entityType"><select name="entityType"><option value="">Any entity type</option><option value="individual">Individual</option><option value="business">Business</option><option value="trust">Trust</option></select></Field>
        </div>
        <Field label="Engagement reason" name="reason"><input name="reason" maxLength={300} required /></Field>
      </div>
    </Form> : <Empty>Create an engagement message template to compose a portal notice.</Empty>}
    {detail && <div className="record stack">
      <div className="split"><h3>{detail.batch.reason}</h3><Status value={detail.batch.status} /></div>
      <p>{detail.recipients.length} {detail.recipients.length === 1 ? 'recipient' : 'recipients'} · {detail.exclusions.length} excluded{detail.batch.send_at && <> · Scheduled from {when(detail.batch.send_at)}</>}</p>
      {detail.samples?.map((sample: Row) => <div className="notice" key={sample.client + sample.to}>
        <p className="muted">{sample.client} · {sample.to}</p><strong>{sample.subject}</strong><MessageText>{sample.body}</MessageText>
      </div>)}
      {detail.untranslated?.map((n: Row) => <p key={n.client + n.address} className="muted">{n.client} ({n.address}) will receive the template's English wording because it has no Spanish version.</p>)}
      {detail.attachments.length > 0 && <p>Attachments included · {detail.attachments.map((f: Row) => f.name).join(', ')}</p>}
      <details><summary>Recipients ({detail.recipients.length})</summary><ul className="list">
        {detail.recipients.map((r: Row) => <li key={r.id}><strong>{r.client}</strong> <small className="muted">{r.address} · {r.basis}</small> <Status value={r.status} />{r.held_reason && <p>{r.held_reason}</p>}</li>)}
      </ul></details>
      <Exclusions items={detail.exclusions} />
      {detail.batch.status === 'previewed' && <Form label="Schedule portal notices" submit={data => schedule(detail.batch, data)} disabled={!detail.samples?.length}>
        <Field label="Delivery time (your local time)" name="sendAt" type="datetime-local" required={false} hint="Leave blank for the next hourly run." />
      </Form>}
    </div>}
    <Exclusions items={exclusions} />
    {batches.some(b => b.status !== 'previewed') && <details>
      <summary>Scheduled and past batches</summary>
      <ul className="list">{batches.filter(b => b.status !== 'previewed').map(b => <li key={b.id}>
        <button className="quiet" onClick={() => run(async () => { clear(); setDetail(await api(`${BATCHES}/${b.id}`)); }, 'Portal batch loaded')}>{b.reason}</button>
        {' '}<Status value={b.status} /> <small className="muted">{when(b.send_at)}</small>
      </li>)}</ul>
    </details>}
  </section>;
}

function Exclusions({ items }: { items: Row[] }) {
  if (!items.length) return null;
  return <div><h4>Excluded recipients ({items.length})</h4><ul className="list">{items.map((item, index) =>
    <li key={index}><strong>{item.client}</strong>{item.address && <> · {item.address}</>} · {item.reason}</li>
  )}</ul></div>;
}
