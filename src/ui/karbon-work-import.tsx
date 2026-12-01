import { useState } from 'react';
import { api, Blotter, type Row, type Run } from './common';

const outcomes: Record<string, string> = { ready: 'Ready to import', imported: 'Imported', alreadyImported: 'Already imported', held: 'Held for review' };
const roles = [['preparer', 'Assignee'], ['reviewer', 'Reviewer'], ['manager', 'Manager'], ['partner', 'Partner']] as const;

function Mapping({ label, from, to }: { label: string; from?: string; to?: string }) {
  return <><dt>{label}</dt><dd>{from && from !== to && <>{from} → </>}{to || 'Unmapped'}</dd></>;
}

export function KarbonWorkImport({ run }: { run: Run }) {
  const [csv, setCsv] = useState(''), [filename, setFilename] = useState(''), [result, setResult] = useState<Row>();
  const review = () => run(async () => {
    setResult(undefined);
    setResult(await api('/import/karbon-preview', { csv }));
  }, 'Karbon preview ready. No jobs were changed.');
  const commit = () => run(async () => {
    const fingerprint = result?.fingerprint;
    setResult(undefined);
    setResult(await api('/import/karbon-commit', { csv, fingerprint }));
  }, 'Karbon import reconciled');

  return <Blotter className="wide"><section className="panel" aria-labelledby="karbon-import-title">
    <h2 id="karbon-import-title">Karbon work import</h2>
    <p className="muted">Export one-off work from Karbon and save the worksheet as CSV. Include the work item key, title, client, work type, status, assignee, start date and due date. Blotter matches existing practice records by name or staff email.</p>
    <label>Karbon work CSV<input type="file" accept=".csv,text/csv" onChange={event => {
      const file = event.currentTarget.files?.[0];
      setCsv(''); setResult(undefined); setFilename(file?.name ?? '');
      if (file) run(async () => {
        if (file.size > 250_000) throw new Error('Choose a Karbon work CSV of at most 250 KB');
        setCsv(await file.text());
      }, 'Karbon work file selected');
    }} /></label>
    {filename && <p className="muted">{filename}</p>}
    <button disabled={!csv} onClick={review}>Preview Karbon work</button>
    {result && <div className="review">
      <h3>Work reconciliation</h3>
      <p role="status">{result.counts.input} rows · {result.counts.ready} ready · {result.counts.imported} imported · {result.counts.alreadyImported} already imported · {result.counts.held} held</p>
      {!!result.ignoredColumns.length && <p className="muted">Columns outside this import: {result.ignoredColumns.join(', ')}</p>}
      <ul className="list">{result.rows.map((row: Row) => <li key={row.line}>
        <strong>{row.title || 'Untitled work'}</strong> <small className="muted">Row {row.line}{row.sourceId && ` · Karbon ID ${row.sourceId}`}</small>
        <p>{outcomes[row.outcome]}{row.jobId && <> · <a href={`/app?job=${encodeURIComponent(row.jobId)}`}>Open job</a></>}</p>
        {row.reasons.length > 0 && <ul>{row.reasons.map((reason: string) => <li key={reason}>{reason}</li>)}</ul>}
        <details open={row.outcome === 'ready'}>
          <summary>Row mapping</summary>
          <dl>
            <Mapping label="Client" from={row.source.client} to={row.mapping.client} />
            <Mapping label="Work type" from={row.source.workType} to={row.mapping.workType} />
            {row.mapping.template && <Mapping label="Template" to={row.mapping.template} />}
            <Mapping label="Status" from={[row.source.status, row.source.subStatus].filter(Boolean).join(' · ')}
              to={[row.mapping.stageLabel, row.mapping.subStatus].filter(Boolean).join(' · ')} />
            {roles.filter(([role]) => row.source[role] || row.mapping[role]).map(([role, label]) =>
              <Mapping key={role} label={label} from={row.source[role]} to={row.mapping[role]} />)}
            <Mapping label="Period start" to={row.mapping.periodStart} />
            <Mapping label="Due date" to={row.mapping.dueDate} />
          </dl>
        </details>
      </li>)}</ul>
      {result.counts.ready > 0 && <button onClick={commit}>Import {result.counts.ready} mapped {result.counts.ready === 1 ? 'job' : 'jobs'}</button>}
    </div>}
  </section></Blotter>;
}
