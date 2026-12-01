import { useEffect, useRef, useState } from 'react';
import { type Row, when } from './common';
import { useT } from './i18n';
import { PortalScan } from './portal-scan';

const maxUploadBytes = 20 * 1048576;
const hash = async (bytes: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map(b => b.toString(16).padStart(2, '0')).join('');
const base64 = (bytes: Uint8Array) => { let s = ''; for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(s); };

/** Only the server stores progress. Original bytes remain in memory until reselection. */
export function PortalUpload({ path, requestId, reload }: { path: string; requestId: string; reload: () => Promise<void> }) {
  const t = useT(), [uploads, setUploads] = useState<Row[]>(), [current, setCurrent] = useState<Row>();
  const [selection, setSelection] = useState<{ file: File; scanPages?: number }>();
  const [scanning, setScanning] = useState(false), [scanUrl, setScanUrl] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [pages, setPages] = useState('1');
  const pause = useRef(false), input = useRef<HTMLInputElement>(null), scanButton = useRef<HTMLButtonElement>(null);
  const requestPath = `${path}/requests/${requestId}/packet-uploads`;
  const call = async (url: string, body?: Row) => {
    const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const b = await r.json() as Row; if (!r.ok) throw new Error(b.error ?? t('portal.uploadFailed')); return b;
  };
  const load = async () => {
    const list = await call(requestPath) as unknown as Row[];
    setUploads(list);
    setCurrent(previous => list.find(u => u.id === previous?.id) ?? previous);
    return list;
  };
  const filed = async (state: Row) => {
    setCurrent(state);
    setSelection(undefined);
    if (input.current) input.current.value = '';
    await reload();
  };
  const refresh = async () => {
    setError('');
    try {
      const list = await load();
      const confirmed = list.find(u => u.id === current?.id);
      if (confirmed?.state === 'completed' && current?.state !== 'completed') await filed(confirmed);
    } catch (e) { setError((e as Error).message); }
  };
  useEffect(() => { void refresh(); return () => { pause.current = true; }; }, [requestPath]);
  useEffect(() => {
    if (!selection?.scanPages) { setScanUrl(''); return; }
    const url = URL.createObjectURL(selection.file);
    setScanUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [selection]);
  const pending = uploads?.filter(u => u.state === 'pending') ?? [];
  const closeScan = () => { setScanning(false); scanButton.current?.focus(); };
  const saveScan = (file: File, scanPages: number) => {
    if (input.current) input.current.value = '';
    setSelection({ file, scanPages });
    setError('');
    closeScan();
  };
  const upload = async (resume?: Row) => {
    if (!selection || !uploads) return;
    const { file, scanPages } = selection;
    setBusy(true); setError(''); pause.current = false;
    let activeId: string | undefined;
    try {
      if (file.size < 1 || file.size > maxUploadBytes) throw new Error(t('upload.sizeError'));
      const bytes = new Uint8Array(await file.arrayBuffer()), sha256 = await hash(bytes);
      let state = resume ? await call(`${path}/packet-uploads/${resume.id}`) : undefined;
      if (state && (state.size !== bytes.length || state.sha256 !== sha256)) throw new Error(t('upload.mismatch'));
      if (!state) state = await call(requestPath, { name: file.name, mime: file.type, size: bytes.length, sha256, pageCount: scanPages ?? Number(pages) });
      activeId = state.id; setCurrent(state);
      while (state.receivedBytes < state.size && !pause.current) {
        const offset = state.receivedBytes, chunk = bytes.subarray(offset, offset + state.limits.chunkBytes);
        state = await call(`${path}/packet-uploads/${state.id}/chunks`, { offset, chunkId: `chunk-${offset}`, sha256: await hash(chunk), contentBase64: base64(chunk) });
        setCurrent(state);
      }
      if (!pause.current) {
        await filed(await call(`${path}/packet-uploads/${state.id}/complete`, {}));
      }
      await load();
    } catch (e) {
      setError(`${(e as Error).message} ${t('upload.retryHelp')}`);
      try {
        const list = await load();
        const confirmed = list.find(u => u.id === activeId);
        if (confirmed) setCurrent(confirmed);
        if (confirmed?.state === 'completed') {
          setError('');
          await filed(confirmed);
        }
      } catch {
        // With stale status, a fresh start could create a second upload.
        setUploads(undefined);
      }
    } finally { setBusy(false); }
  };
  return <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
    <p className="muted">{t('upload.help')}</p>
    {!pending.length && <button type="button" ref={scanButton} className="quiet" aria-expanded={scanning} disabled={busy || !uploads} onClick={() => setScanning(!scanning)}>{t('scan.start')}</button>}
    {scanning && !pending.length && <PortalScan maxBytes={maxUploadBytes} onSave={saveScan} onClose={closeScan} />}
    <div hidden={scanning && !pending.length}>
      <label className="upload">{pending.length ? t('upload.reselect') : t('portal.chooseFile')}<input ref={input} type="file" disabled={busy} onChange={e => {
        const file = e.target.files?.[0];
        setSelection(file ? { file } : undefined);
      }} /></label>
      {selection?.scanPages && <>
        <p>{t('scan.prepared', { name: selection.file.name, n: selection.scanPages })}</p>
        {scanUrl && <p><a href={scanUrl} download={selection.file.name}>{t('scan.download')}</a>{' '}
          <span className="muted">{t('scan.downloadHelp')}</span>
        </p>}
      </>}
      {!pending.length && !selection?.scanPages && <label>{t('upload.pages')}<input type="number" min="1" max="2000" value={pages} disabled={busy} onChange={e => setPages(e.target.value)} /></label>}
      {!pending.length && <button type="button" disabled={busy || !selection || !uploads} onClick={() => upload()}>{t('upload.start')}</button>}
    </div>
    {current && <div role="status" aria-live="polite"><p>{current.name}: {t('upload.confirmed', { received: current.receivedBytes, total: current.size })} · {current.state === 'completed' ? t('upload.filed') : busy ? t('upload.uploading') : t('upload.paused')}</p>
      <progress aria-label={t('upload.progress')} max={current.size} value={current.receivedBytes} />
    </div>}
    {busy && <button type="button" className="quiet" onClick={() => { pause.current = true; }}>{t('upload.pause')}</button>}
    {error && <p className="error" role="alert">{error}</p>}
    {!uploads && error && !busy && <button type="button" className="quiet" onClick={refresh}>{t('upload.refresh')}</button>}
    {pending.map(u => <div className="record" key={u.id}>
      <p><strong>{u.name}</strong> · {t('upload.confirmed', { received: u.receivedBytes, total: u.size })} · {t('upload.expires', { date: when(u.expiresAt) })}</p>
      <button type="button" disabled={busy || !selection} onClick={() => upload(u)}>{t('upload.resume')}</button>{' '}
      <button type="button" className="quiet" disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try { await call(`${path}/packet-uploads/${u.id}/cancel`, {}); if (current?.id === u.id) setCurrent(undefined); await load(); }
        catch (e) { setUploads(undefined); setError((e as Error).message); } finally { setBusy(false); }
      }}>{t('upload.cancel')}</button>
    </div>)}
  </div>;
}
