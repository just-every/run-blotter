import { useEffect, useRef, useState } from 'react';
import { useT } from './i18n';
import { importPhoto, pagePhoto, statementPdf, type PagePhoto, type ScanPage } from './statement-scan';

const edges = [
  ['top', 'bottom', 'scan.top'], ['right', 'left', 'scan.right'],
  ['bottom', 'top', 'scan.bottom'], ['left', 'right', 'scan.left'],
] as const;
const stopCamera = (stream: MediaStream | null) => stream?.getTracks().forEach(track => track.stop());

export function PortalScan({ maxBytes, onSave, onClose }: { maxBytes: number; onSave: (file: File, pageCount: number) => void; onClose: () => void }) {
  const t = useT();
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [stream, setStream] = useState<MediaStream>();
  const [ready, setReady] = useState(false);
  const [opening, setOpening] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const camera = useRef<MediaStream | null>(null);
  const cameraRequest = useRef<AbortController | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const urls = useRef(new Set<string>());
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cameraRequest.current?.abort();
      stopCamera(camera.current);
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current.clear();
    };
  }, []);
  useEffect(() => { if (video.current && stream) video.current.srcObject = stream; }, [stream]);

  const openCamera = async () => {
    const request = new AbortController();
    cameraRequest.current = request;
    setOpening(true);
    setError('');
    try {
      const opened = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
        facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 },
      } });
      if (request.signal.aborted) { stopCamera(opened); return; }
      camera.current = opened;
      setStream(opened);
    } catch {
      if (!request.signal.aborted) setError(t('scan.cameraError'));
    } finally {
      if (!request.signal.aborted) {
        cameraRequest.current = null;
        setOpening(false);
      }
    }
  };

  const closeCamera = () => {
    cameraRequest.current?.abort();
    cameraRequest.current = null;
    stopCamera(camera.current);
    camera.current = null;
    setOpening(false);
    setStream(undefined);
    setReady(false);
  };

  const addPhoto = async (makePhoto: () => Promise<PagePhoto>) => {
    setWorking(true);
    setError('');
    try {
      const photo = await makePhoto();
      if (!mounted.current) return;
      const url = URL.createObjectURL(photo.jpeg);
      urls.current.add(url);
      setPages(previous => [...previous, { ...photo, url, crop: { top: 0, right: 0, bottom: 0, left: 0 } }]);
    } catch {
      if (mounted.current) setError(t('scan.photoError'));
    } finally { if (mounted.current) setWorking(false); }
  };

  const takePhoto = () => {
    const source = video.current;
    if (source?.videoWidth && source.videoHeight) void addPhoto(() => pagePhoto(source, source.videoWidth, source.videoHeight));
  };

  const move = (index: number, offset: number) => {
    const ordered = [...pages];
    [ordered[index], ordered[index + offset]] = [ordered[index + offset], ordered[index]];
    setPages(ordered);
  };

  const remove = (page: ScanPage) => {
    URL.revokeObjectURL(page.url);
    urls.current.delete(page.url);
    setPages(pages.filter(item => item.url !== page.url));
  };

  const save = async () => {
    closeCamera();
    setWorking(true);
    setError('');
    try {
      const pdf = await statementPdf(pages, t('scan.filename'));
      if (!mounted.current) return;
      if (pdf.size > maxBytes) setError(t('scan.sizeError'));
      else onSave(pdf, pages.length);
    } catch {
      if (mounted.current) setError(t('scan.pdfError'));
    } finally { if (mounted.current) setWorking(false); }
  };

  return <div className="statement-scan">
    {stream && <video className="scan-preview" ref={video} autoPlay playsInline muted onPlaying={() => setReady(true)} />}
    <div className="actions">
      <button type="button" className={stream || opening ? 'quiet' : undefined}
        disabled={!stream && !opening && (working || pages.length >= 2000)}
        onClick={stream || opening ? closeCamera : openCamera}>
        {t(stream || opening ? 'scan.closeCamera' : 'scan.openCamera')}
      </button>
      {stream && <button type="button" disabled={!ready || working || pages.length >= 2000} onClick={takePhoto}>{t('scan.take')}</button>}
    </div>
    <label className="upload">{t('scan.photo')}<input type="file" accept="image/*" capture="environment" disabled={working || pages.length >= 2000}
      onChange={e => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (file) {
          closeCamera();
          void addPhoto(() => importPhoto(file));
        }
      }} /></label>
    {pages.length > 0 && <>
      <p className="muted">{t('scan.cropHelp')}</p>
      <ol className="scan-pages" role="list">{pages.map((page, index) => {
        const n = index + 1;
        const { top, right, bottom, left } = page.crop;
        return <li key={page.url} className="record">
          <fieldset disabled={working}>
            <legend>{t('scan.page', { n })}</legend>
            <div className="scan-preview scan-crop">
              <img src={page.url} alt={t('scan.preview', { n })} />
              <span aria-hidden="true" style={{ top: `${top}%`, right: `${right}%`, bottom: `${bottom}%`, left: `${left}%` }} />
            </div>
            <div className="scan-edges">
              {edges.map(([edge, opposite, label]) => <label key={edge}>
                {t(label)} <span aria-hidden="true">{page.crop[edge]}%</span>
                <input type="range" min={0} max={90 - page.crop[opposite]} value={page.crop[edge]}
                  aria-valuetext={`${page.crop[edge]}%`} onChange={e => {
                    const value = e.target.valueAsNumber;
                    setPages(pages.map(item => item.url === page.url ? { ...item, crop: { ...item.crop, [edge]: value } } : item));
                  }} />
              </label>)}
            </div>
            <div className="actions">
              <button type="button" className="quiet" disabled={index === 0} onClick={() => move(index, -1)}>{t('scan.earlier', { n })}</button>
              <button type="button" className="quiet" disabled={index === pages.length - 1} onClick={() => move(index, 1)}>{t('scan.later', { n })}</button>
              <button type="button" className="quiet" onClick={() => remove(page)}>{t('scan.remove', { n })}</button>
            </div>
          </fieldset>
        </li>;
      })}</ol>
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="actions">
      <button type="button" disabled={working || !pages.length} onClick={save}>{t('scan.save')}</button>
      <button type="button" className="quiet" onClick={onClose}>{t('scan.discard')}</button>
    </div>
  </div>;
}
