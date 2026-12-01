import { useEffect, useState } from 'react';
import type { previewTaxPacket, TaxPacketSource } from '../blotter/tax-preparation-packet';
import { api, download, type Row, type Run } from './common';

type Source = Pick<TaxPacketSource, 'fileId' | 'name' | 'size' | 'requestLabel' | 'version'>;
type Preview = Awaited<ReturnType<typeof previewTaxPacket>>;

export function TaxPreparationPacket({ detail, run }: { detail: Row; run: Run }) {
  const base = `/jobs/${detail.job.id}/deadline/tax-packet`;
  const [sources, setSources] = useState<Source[]>();
  const [sourceError, setSourceError] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    api(base).then(({ sources }) => {
      if (!current) return;
      setSources(sources);
      setSourceError('');
    }).catch(() => { if (current) setSourceError('The source PDFs could not be loaded.'); });
    return () => { current = false; };
  }, [base, detail]);
  const fileIds = sources?.filter(file => selected.includes(file.fileId)).map(file => file.fileId) ?? [];
  const review = async () => {
    setPreview(undefined);
    setBusy(true);
    try { await run(async () => { setPreview(await api(base + '/preview', { fileIds })); }, ''); }
    finally { setBusy(false); }
  };
  const approve = async (packet: Preview) => {
    setBusy(true);
    try { await run(() => download('/api/blotter' + base + '/download', undefined, { preview: packet.preview, approved: true }), ''); }
    finally { setBusy(false); }
  };
  return <section aria-label="Tax preparation packet" className="stack">
    <h3>Tax preparation packet</h3>
    <p className="muted">Download source PDFs and a manifest to hand off to your tax software. Filing status stays as recorded.</p>
    {sourceError ? <p role="alert">{sourceError}</p>
      : !sources ? <p>Loading source PDFs…</p>
      : !sources.length ? <p>Start with a current PDF from an accepted request. Resolve any pending or returned file reviews first.</p>
      : <fieldset className="stack" disabled={busy}>
        <legend>Select PDFs from accepted requests</legend>
        {sources.map(file => <label className="check" key={file.fileId}>
          <input type="checkbox" checked={selected.includes(file.fileId)} onChange={event => {
            setSelected(event.target.checked ? [...selected, file.fileId] : selected.filter(id => id !== file.fileId));
            setPreview(undefined);
          }} />
          <span>{file.name} · v{file.version} <small className="muted">· {file.requestLabel}</small></span>
        </label>)}
        <button type="button" disabled={!fileIds.length} onClick={review}>Preview packet</button>
      </fieldset>}
    {preview && <div className="stack">
      <h4>Packet preview</h4>
      <p>{preview.manifest.return.clientName} · Form {preview.manifest.return.form} · {preview.manifest.return.jurisdiction} · tax year {preview.manifest.return.taxYear}</p>
      <p className="muted">Period {preview.manifest.return.periodStart} to {preview.manifest.return.periodEnd}</p>
      <ul>{preview.manifest.files.map(file => <li key={file.fileId}>{file.name} · version {file.version}<br />
        <small className="muted" style={{ overflowWrap: 'anywhere' }}>SHA-256 {file.sha256}</small></li>)}</ul>
      <button type="button" disabled={busy} onClick={() => approve(preview)}>Approve and download ZIP</button>
    </div>}
  </section>;
}
