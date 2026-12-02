import { useEffect, useRef, useState } from 'react';
import { ImportContacts, ImportEntityDecision, ImportMapping, type ImportColumns, type ImportDecisions } from './import-mapping';
import { readClientListFile } from './import-file';
import { Blotter, api, taxId, Empty, type Row, type Run } from './common';
import { KarbonWorkImport } from './karbon-work-import';

function workbookBase64(file: File): Promise<string> {
  if (file.size > 1_000_000) throw new Error('Choose a Karbon .xlsx workbook of at most 1 MB');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(',', 2)[1]);
    reader.onerror = () => reject(new Error('Could not read the workbook. Choose the file again.'));
    reader.readAsDataURL(file);
  });
}

export function MoveIn({ run, tick }: { run: Run; tick: number }) {
  const [csv, setCsv] = useState(''), [filename, setFilename] = useState('clients.csv'), [preview, setPreview] = useState<Row>();
  const [format, setFormat] = useState('csv'), [workbook, setWorkbook] = useState('');
  const [review, setReview] = useState<Row>(), [columns, setColumns] = useState<ImportColumns>();
  const [columnError, setColumnError] = useState(''), [mappedCsv, setMappedCsv] = useState('');
  const [mapping, setMapping] = useState<Record<string, string>>({}), [decisions, setDecisions] = useState<ImportDecisions>({});
  const revision = useRef(0);
  const [marketingAttested, setMarketingAttested] = useState(false);
  const [jobs, setJobs] = useState<Row[]>([]), [journal, setJournal] = useState<Row>();
  useEffect(() => { api('/import').then(s => setJobs(s.jobs)).catch(e => run(async () => { throw e; })); }, [tick]);
  useEffect(() => {
    let active = true;
    setColumns(undefined); setColumnError(''); setMappedCsv('');
    if (!csv) return;
    const timer = setTimeout(() => {
      api('/import/columns', { csv }).then(result => {
        if (!active) return;
        setColumns(result); setMapping(result.defaults); setMappedCsv(csv);
      }).catch(error => { if (active) setColumnError(error.message); });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [csv]);
  const invalidate = () => { revision.current++; setPreview(undefined); setMarketingAttested(false); };
  const changeCsv = (value: string) => {
    invalidate(); setReview(undefined); setDecisions({}); if (value !== csv) setMapping({}); setCsv(value);
  };
  const isKarbon = format === 'karbon-contacts';
  const source = isKarbon ? { format, workbook } : { csv, mapping };
  const request = { ...source, filename, decisions };
  const chooseFile = (file: File) => {
    changeCsv(''); setWorkbook('');
    const current = revision.current;
    run(async () => {
      if (isKarbon) {
        const value = await workbookBase64(file);
        if (revision.current === current) {
          setFilename(file.name);
          setWorkbook(value);
        }
      } else {
        const contents = await readClientListFile(file);
        if (revision.current === current) {
          setFilename(contents.filename);
          changeCsv(contents.csv);
        }
      }
    });
  };
  const unresolved = review?.clients.some((client: Row) => client.requiresDecision && !decisions[client.sourceId]);
  const dryRun = () => run(async () => {
    const current = revision.current;
    const result = await api('/import/preview', request);
    if (revision.current === current) { setPreview(result); setReview(result); }
  }, 'Dry run complete; nothing was changed');
  const downloadOriginal = (jobId: string, hash: string) => run(async () => {
    const current = await api('/import/status', { id: jobId });
    const original = current.originals.find((item: Row) => item.sha256 === hash);
    if (original?.original.status !== 'retained') throw new Error('The original workbook is no longer available.');
    const bytes = Uint8Array.from(atob(original.original.base64), character => character.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: original.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }, 'Original workbook downloaded');
  return <div className="grid">
    <KarbonWorkImport run={run} />
    <Blotter className="wide"><section className="panel">
      <h2>Client and contact import</h2>
      <label>Import format<select value={format} onChange={event => {
        changeCsv(''); setWorkbook(''); setFilename('clients.csv'); setFormat(event.target.value);
      }}>
        <option value="csv">Client list CSV or TaxDome Accounts ZIP</option>
        <option value="karbon-contacts">Karbon contact details (.xlsx)</option>
      </select></label>
      {isKarbon && <p className="muted">In Karbon, open Contacts and use Export to download the contact details workbook. Upload that file here.</p>}
      <label>{isKarbon ? 'Karbon workbook' : 'Client list file'}<input key={format} type="file" accept={isKarbon ? '.xlsx' : '.csv,.zip,text/csv,application/zip'} onChange={e => { const file = e.target.files?.[0]; if (file) chooseFile(file); }} /></label>
      {!isKarbon && <label>CSV contents<textarea rows={7} value={csv} onChange={e => { setFilename('clients.csv'); changeCsv(e.target.value); }} /></label>}
      {!isKarbon && columnError && <p className="error" role="alert">{columnError}</p>}
      {!isKarbon && csv && !columns && !columnError && <p role="status">Reading CSV columns…</p>}
      {!isKarbon && columns?.sourceFormat === 'taxdome-accounts' && <p role="status">TaxDome Accounts export detected. Account names, types, tags and linked contact names are mapped automatically. New accounts start active.</p>}
      {!isKarbon && !!columns?.fields.length && mappedCsv === csv && <ImportMapping columns={columns} mapping={mapping} change={(field, source) => {
        invalidate(); setReview(undefined); setDecisions({}); setMapping(previous => ({ ...previous, [field]: source }));
      }} />}
      <button disabled={isKarbon ? !workbook : !csv || !columns || mappedCsv !== csv} onClick={dryRun}>Preview (dry run)</button>
      {review && <div className="review">
        <h3>Dry run</h3>
        {!preview && <p role="status">Import decisions changed. Preview again before committing.</p>}
        <p>{filename} · {review.summary.rows ?? review.summary.clients} {(review.summary.rows ?? review.summary.clients) === 1 ? 'row' : 'rows'} · {review.clients.length} entities</p>
        {review.summary.errors.map((m: string) => <p key={m} className="error">{m}</p>)}
        {review.summary.warnings.map((m: string) => <p key={m} className="muted">{m}</p>)}
        {unresolved && <p className="error">Review each possible duplicate and explicitly choose whether to keep it separate or match an existing entity.</p>}
        <ul className="list">{review.clients.map((c: Row) => <li key={c.sourceId}>
          <strong>{c.name}</strong> <small className="muted">{taxId(c.abn)} {c.contactEmail}</small>
          {columns?.sourceFormat === 'taxdome-accounts' && <ImportAccountFields client={c} />}
          {!!c.contacts?.length && <ImportContacts contacts={c.contacts} />}
          <ImportEntityDecision client={c} decision={decisions[c.sourceId] ?? (c.requiresDecision ? undefined : c.decision)} change={decision => {
            invalidate(); setDecisions(previous => ({ ...previous, [c.sourceId]: decision }));
          }} />
        </li>)}</ul>
        {!!review.marketing?.length && <section aria-label="Imported marketing consent">
          <h3>Imported marketing consent</h3>
          <p className="muted">Email permission does not grant marketing consent. A subscribed label alone imports as not granted. Withdrawals apply across the firm; without a capture date they take effect when imported.</p>
          <ul className="list">{review.marketing.map((m: Row, i: number) => <li key={i}><strong>{m.client} · {m.contact}</strong><p>{m.address}</p><p>{m.kind === 'grant' ? 'Explicit opt-in' : m.kind === 'withdraw' ? `Withdrawal (${m.status})` : 'Not granted'}{m.actedAt && ` · ${m.actedAt}`}</p>{m.wording && <p>{m.wording} · {m.version} · {m.language}</p>}{m.evidence && <p>Evidence: {m.evidence}</p>}{m.reason && <p>{m.reason}</p>}</li>)}</ul>
          {review.marketing.some((m: Row) => m.kind === 'grant') && <label><input type="checkbox" checked={marketingAttested} onChange={e => setMarketingAttested(e.target.checked)} />{review.marketingAttestation}</label>}
        </section>}
        <button disabled={!preview || (review.marketing?.some((m: Row) => m.kind === 'grant') && !marketingAttested) || review.summary.errors.length > 0 || unresolved} onClick={() => run(() => api('/import/commit', { ...request, fingerprint: preview!.fingerprint, marketingAttested }), 'Import committed. The journal below shows its progress.')}>Import these clients</button>
      </div>}
    </section></Blotter>
    <section className="panel">
      <h2>Import journal</h2>
      {!jobs.length && <Empty>No imports yet.</Empty>}
      {jobs.map(j => <article key={j.id} className="record">
        <strong>{j.state}</strong> <small className="muted">{j.mappingVersion === 'karbon-contacts-v1' && 'Karbon · '}{j.checkpoint} / {j.total} entries · {j.id}</small>
        <div className="actions">
          <button className="quiet" onClick={() => run(async () => setJournal(await api('/import/status', { id: j.id })), 'Journal opened')}>View journal</button>
          {!['completed', 'undone', 'undoing'].includes(j.state) && <button onClick={() => run(() => api('/import/resume', { id: j.id }), 'Import resumed')}>Resume</button>}
          {['completed', 'undoing'].includes(j.state) && <button className="quiet" onClick={() => run(() => api('/import/undo', { id: j.id }), 'Undo processed. Clients that already have jobs are kept.')}>Undo import</button>}
        </div>
      </article>)}
      {journal && <details open><summary>Journal and undo report</summary>
        {journal.job.mappingVersion === 'karbon-contacts-v1' && journal.originals.filter((item: Row) => item.original.status === 'retained').map((item: Row) =>
          <button key={item.sha256} className="quiet" onClick={() => downloadOriginal(journal.job.id, item.sha256)}>Download original workbook</button>)}
        <pre>{JSON.stringify({ job: journal.job, undo: journal.undo, originals: journal.originals?.map?.((o: Row) => ({ name: o.name, sha256: o.sha256, status: o.original?.status, reason: o.original?.reason })) }, null, 2)}</pre>
      </details>}
    </section>
  </div>;
}

function ImportAccountFields({ client }: { client: Row }) {
  const tags: string[] = JSON.parse(client.tags);
  const fields = Object.entries(JSON.parse(client.fields));
  return <dl>
    <dt>Account ID</dt><dd>{client.sourceId.slice('taxdome:account:'.length)}</dd>
    <dt>Entity type</dt><dd>{client.entity_type}</dd>
    {!!tags.length && <><dt>Tags</dt><dd><ul>{tags.map(tag => <li key={tag}>{tag}</li>)}</ul></dd></>}
    {fields.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{String(value)}</dd></div>)}
  </dl>;
}
