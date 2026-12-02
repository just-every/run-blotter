import { useEffect, useState } from 'react';
import { api, Field, Form, type Row, type Run } from './common';

export function FirmSettings({ run, tick }: { run: Run; tick: number }) {
  const [firm, setFirm] = useState<Row>(), [preview, setPreview] = useState<Row>();
  useEffect(() => { api('/firm/settings').then(setFirm).catch(e => run(async () => { throw e; })); }, [tick]);
  if (!firm) return null;
  const save = (data: Row, message: string) => run(async () => { setFirm(await api('/firm/settings', data)); }, message);
  return <section className="panel wide">
    <h2>Firm settings</h2>
    <Form key={JSON.stringify([firm.currency, firm.timeZone, firm.locale])} label="Save localization" submit={data => save(data, 'Localization saved')}>
      <div className="row">
        <Field label="Default currency" name="currency"><select name="currency" defaultValue={firm.currency}><option>USD</option><option>AUD</option></select></Field>
        <Field label="IANA time zone" name="timeZone" value={firm.timeZone} />
        <Field label="Locale" name="locale"><select name="locale" defaultValue={firm.locale}><option value="en-US">English (United States)</option><option value="en-AU">English (Australia)</option></select></Field>
      </div>
    </Form>
    <details><summary>Practice details</summary>
      <PracticeDetails firm={firm} save={save} />
    </details>
    <details><summary>US tax profile (optional)</summary>
      <p className="muted">Fill in these fields if your practice needs to record US tax details. US marketing emails also use the state and ZIP from this profile.</p>
      <Form key={JSON.stringify([firm.ein, firm.entity, firm.state, firm.zip])} label="Save US tax profile" submit={data => save(data, 'US tax profile saved')}>
        <div className="row"><Field label="Firm EIN" name="ein" value={firm.ein} required={false} />
          <Field label="Entity classification" name="entity"><select name="entity" defaultValue={firm.entity}>{['Sole proprietor', 'LLC', 'Partnership', 'S corporation', 'C corporation', 'Nonprofit', 'Trust'].map(v => <option key={v}>{v}</option>)}</select></Field></div>
        <div className="row"><Field label="State or territory" name="state" value={firm.state} required={false} /><Field label="ZIP code" name="zip" value={firm.zip} required={false} /></div>
      </Form>
    </details>
    <details><summary>Check a date and notification window</summary>
      <Form label="Check firm time" submit={async data => setPreview(await api('/firm/time?at=' + encodeURIComponent(data.at)))}>
        <Field label="Instant with UTC offset" name="at" value="2026-11-01T06:30:00Z" />
      </Form>
      {preview && <p role="status">{preview.localDate} {preview.localTime} {preview.zone} · staff email {preview.notificationsAllowed ? 'within notification hours' : 'deferred'}</p>}
    </details>
  </section>;
}

function PracticeDetails({ firm, save }: { firm: Row; save: (data: Row, message: string) => Promise<void> }) {
  const { name, address, city, fiscalYearEnd, services, notificationStart, notificationEnd, calendars } = firm;
  return <Form key={JSON.stringify([name, address, city, fiscalYearEnd, services, notificationStart, notificationEnd, calendars])} label="Save practice details" submit={data => {
    const dates = String(data.calendars).split('\n').filter(s => s.trim()).map(line => {
      const [name, jurisdiction, dueDate, ...source] = line.split('|').map(s => s.trim());
      return { name, jurisdiction, dueDate, source: source.join('|').trim() };
    });
    return save({ ...data, calendars: dates }, 'Practice details saved');
  }}>
    <Field label="Firm name" name="name" value={name} />
    <div className="row"><Field label="Street address" name="address" value={address} required={false} /><Field label="City" name="city" value={city} required={false} /></div>
    <Field label="Fiscal year end (MM-DD)" name="fiscalYearEnd" value={fiscalYearEnd} />
    <Field label="Service lines (one per line)" name="services"><textarea name="services" rows={3} required defaultValue={services.join('\n')} /></Field>
    <div className="row"><Field label="Staff email notification start" name="notificationStart" type="time" value={notificationStart} /><Field label="Staff email notification end" name="notificationEnd" type="time" value={notificationEnd} /></div>
    <p className="muted">Start included, end excluded, in the firm time zone. An end before the start spans midnight; equal times allow all day. In-app alerts appear immediately. Deferred staff emails are released by the hourly scheduler during these hours. Client sends and sign-in emails keep their existing behavior.</p>
    <Field label="Recorded filing calendar" name="calendars" hint="One per line: name | jurisdiction | YYYY-MM-DD | source or firm-defined label"><textarea name="calendars" rows={5} defaultValue={calendars.map((c: Row) => `${c.name} | ${c.jurisdiction} | ${c.dueDate} | ${c.source}`).join('\n')} /></Field>
    <p className="muted">Record your practice’s filing dates with their sources.</p>
  </Form>;
}
