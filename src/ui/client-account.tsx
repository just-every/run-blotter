import { SmsConsent } from './sms-consent';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { AiDisclosure } from './ai-disclosure';
import { Field, Form, Status, type Row } from './common';
import { ClientBilling } from './client-billing';
import { PortalUpload } from './portal-upload';
import { LanguageProvider, useLanguage, useT } from './i18n';
import type { Language } from '../i18n/catalog';
import type { PortalBranding } from '../blotter/portal-branding';

type ClientBranding = PortalBranding & { companyPortal?: { contactEmail: string | null } };
const BASE = '/api/blotter/client';
async function call(path: string, body?: Row) {
  const response = await fetch(BASE + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const result = await response.json().catch(() => ({})) as Row;
  if (!response.ok) throw Object.assign(new Error(result.error ?? 'Request failed'), { status: response.status });
  return result;
}

/** PORTAL-002: the signed-in client portal. An emailed link proves the address; a second factor follows; one entity shows at a time. */
export function ClientAccount() {
  const [me, setMe] = useState<Row | null>(), [entity, setEntity] = useState<Row>(), [chosen, setChosen] = useState(''), [link, setLink] = useState<{ kind: 'invite' | 'signin'; token: string }>();
  const [publicLanguage, setPublicLanguage] = useState<Language>('en');
  const [notice, setNotice] = useState(''), [failure, setFailure] = useState(''), [codes, setCodes] = useState<string[]>([]), [branding, setBranding] = useState<ClientBranding>();
  const load = async () => {
    try { const m = await call('/me'); setMe(m); const first = m.entities.find((e: Row) => e.clientId === chosen) ?? m.entities[0]; setChosen(first?.clientId ?? ''); setEntity(first ? await call(`/entities/${first.clientId}`) : undefined); }
    catch (e) { if ((e as { status?: number }).status === 401) { setMe(null); setEntity(undefined); } else setFailure((e as Error).message); }
  };
  useEffect(() => {
    const query = new URLSearchParams(window.location.search), invite = query.get('invite'), signin = query.get('signin');
    setPublicLanguage(query.get('lang') === 'es' ? 'es' : 'en');
    // The token leaves the address bar at once; it is spent only when the client presses the button.
    if (invite || signin) { setLink(invite ? { kind: 'invite', token: invite } : { kind: 'signin', token: signin! }); window.history.replaceState(null, '', '/client'); }
    load(); call('/branding').then(value => setBranding(value as ClientBranding)).catch(e => setFailure(e.message));
  }, []);
  const act = async (work: () => Promise<string | void>) => { setFailure(''); setNotice(''); try { const message = await work(); if (message) setNotice(message); } catch (e) { setFailure((e as Error).message); } };
  const language = (entity?.language ?? me?.language ?? publicLanguage) as Language;
  return <LanguageProvider language={language}>
    <Page branding={branding} me={me} entity={entity} chosen={chosen} link={link} notice={notice} failure={failure} codes={codes}
      spend={() => act(async () => { await call(link!.kind === 'invite' ? '/accept' : '/sign-in/confirm', { token: link!.token }); setLink(undefined); await load(); })}
      choose={clientId => act(async () => { setChosen(clientId); setEntity(await call(`/entities/${clientId}`)); })}
      act={act} load={load} setCodes={setCodes} setEntity={setEntity} setMe={setMe} />
  </LanguageProvider>;
}

type PageProps = { branding?: ClientBranding; me?: Row | null; entity?: Row; chosen: string; link?: { kind: 'invite' | 'signin'; token: string }; notice: string; failure: string; codes: string[]; spend: () => void; choose: (clientId: string) => void;
  act: (work: () => Promise<string | void>) => Promise<void>; load: () => Promise<void>; setCodes: (codes: string[]) => void; setEntity: Dispatch<SetStateAction<Row | undefined>>; setMe: (me: Row | null) => void };

function Page(p: PageProps) {
  const t = useT(), language = useLanguage();
  const name = p.branding?.displayName || p.branding?.name || p.me?.firm;
  const errorText = !p.failure || language === 'en' ? p.failure
    : /recovery code/i.test(p.failure) ? t('account.error.recovery')
    : /code is not right|6.digit/i.test(p.failure) ? t('account.error.code')
    : /Too many incorrect/i.test(p.failure) ? t('account.error.locked')
    : /expired|already used|not valid/i.test(p.failure) ? t('account.error.expired')
    : t('account.error.request');
  return <div className="portal"><main id="portal-main" className="stack" style={p.branding?.accent ? { borderTop: `6px solid ${p.branding.accent}`, paddingTop: '1rem' } : undefined}>
    {p.branding?.logo && <img src={p.branding.logo} alt={t('account.logo')} style={{ maxHeight: 64, maxWidth: 220, objectFit: 'contain', alignSelf: 'flex-start' }} />}
    {name && <p className="eyebrow">{name}</p>}<h1>{t('account.title')}</h1>
    {p.branding?.welcomeMessage && <p className="portal-welcome">{p.branding.welcomeMessage}</p>}
    {p.notice && <p className="notice" role="status">{p.notice}</p>}{p.failure && <p className="error" role="alert">{errorText}</p>}
    {p.link ? <section className="panel"><button onClick={p.spend}>{t(p.link.kind === 'invite' ? 'account.accept' : 'account.continue')}</button></section>
      : p.me === undefined ? null : p.me === null ? <SignIn act={p.act} companyPortal={p.branding?.companyPortal} />
      : p.codes.length ? <RecoveryCodes codes={p.codes} done={() => { p.setCodes([]); p.load(); }} />
      : p.me.mfa ? <Factor need={p.me.mfa} act={p.act} load={p.load} setCodes={p.setCodes} />
      : <Home {...p} me={p.me} />}
    <AiDisclosure />
  </main></div>;
}

function SignIn({ act, companyPortal }: { act: PageProps['act']; companyPortal?: ClientBranding['companyPortal'] }) {
  const t = useT();
  return <section className="panel" aria-labelledby="sign-in"><h2 id="sign-in">{t('account.signIn')}</h2>
    <Form label={t('account.sendLink')} submit={async (data, form) => act(async () => { await call('/sign-in', { email: data.email }); form.reset(); return t('account.linkSent'); })}>
      <Field label={t('account.email')} name="email" type="email" />
    </Form>
    {companyPortal && <>
      <p>{t('account.secureUpload')}</p>
      <p>{companyPortal.contactEmail
        ? <a href={`mailto:${encodeURIComponent(companyPortal.contactEmail).replace('%40', '@')}`}>{t('account.contactPractice')}</a>
        : <a href="/intake">{t('account.contactPractice')}</a>}</p>
      <p><a href="/signin">{t('account.staffSignIn')}</a></p>
    </>}
  </section>;
}

function Factor({ need, act, load, setCodes }: { need: 'enroll' | 'verify'; act: PageProps['act']; load: () => Promise<void>; setCodes: (codes: string[]) => void }) {
  const t = useT(), [setup, setSetup] = useState<Row>(), [recovery, setRecovery] = useState(false);
  if (need === 'enroll') return <section className="panel stack" aria-labelledby="enroll"><h2 id="enroll">{t('account.enrollTitle')}</h2><p>{t('account.enrollIntro')}</p>
    {!setup ? <button onClick={() => act(async () => setSetup(await call('/factor/start', {})))}>{t('account.start')}</button> : <>
      <p>{t('account.key')}: <code>{setup.secret}</code></p><p className="muted" style={{ overflowWrap: 'anywhere' }}><a href={setup.uri}>{setup.uri}</a></p>
      <Form label={t('account.confirm')} submit={async data => act(async () => { setCodes((await call('/factor/confirm', { code: data.code })).recoveryCodes); })}><Field label={t('account.code')} name="code" /></Form>
    </>}</section>;
  return <section className="panel stack" aria-labelledby="verify"><h2 id="verify">{t('account.verifyTitle')}</h2>
    {recovery ? <Form label={t('account.useRecovery')} submit={async data => act(async () => { await call('/verify', { recoveryCode: data.recoveryCode }); await load(); return t('account.recovered'); })}><Field label={t('account.recoveryCode')} name="recoveryCode" /></Form>
      : <><Form label={t('account.confirm')} submit={async data => act(async () => { await call('/verify', { code: data.code }); await load(); })}><Field label={t('account.code')} name="code" /></Form>
        <button className="quiet" onClick={() => setRecovery(true)}>{t('account.recovery')}</button></>}
  </section>;
}

function RecoveryCodes({ codes, done }: { codes: string[]; done: () => void }) {
  const t = useT();
  return <section className="panel stack" aria-labelledby="codes"><h2 id="codes">{t('account.codesTitle')}</h2><p>{t('account.codesIntro')}</p>
    <ul className="list">{codes.map(c => <li key={c}><code>{c}</code></li>)}</ul><button onClick={done}>{t('account.codesDone')}</button></section>;
}

function Home(p: PageProps & { me: Row }) {
  const t = useT(), e = p.entity, path = e ? `${BASE}/entities/${e.clientId}` : '';
  const signOut = () => p.act(async () => { await call('/sign-out', {}); p.setMe(null); p.setEntity(undefined); return t('account.signedOut'); });
  if (!p.me.entities.length || !e) return <section className="panel"><p>{t('account.noEntities')}</p><button className="quiet" onClick={signOut}>{t('account.signOut')}</button></section>;
  return <>
    <section className="panel split">
      {p.me.entities.length > 1 ? <Field label={t('account.switch')} name="entity"><select name="entity" value={p.chosen} onChange={event => p.choose(event.target.value)}>{p.me.entities.map((x: Row) => <option key={x.clientId} value={x.clientId}>{x.name}</option>)}</select></Field>
        : <p><strong>{e.name}</strong></p>}
      <button className="quiet" onClick={signOut}>{t('account.signOut')}</button>
    </section>
    <DocumentRequests key={e.clientId} entity={e} path={path} setEntity={p.setEntity} />
    <section className="panel" aria-labelledby="work"><h2 id="work">{t('account.work')}</h2>
      {e.work.length ? <ul className="list">{e.work.map((w: Row) => <li key={w.id}>{t('account.workLine', { title: w.title, period: w.period, status: w.progress.status })}<br /><small className="muted">{w.progress.nextAction}</small></li>)}</ul> : <p className="muted">{t('account.none')}</p>}
    </section>
    <section className="panel" aria-labelledby="documents"><h2 id="documents">{t('account.documents')}</h2>
      {e.documents.length ? <ul className="list">{e.documents.map((d: Row) => <li key={d.ref}>{d.locked ? t('account.lockedFile', { name: d.name }) : <a href={`${path}/files/${encodeURIComponent(d.ref)}`}>{t('account.download', { name: d.name })}</a>}</li>)}</ul> : <p className="muted">{t('account.none')}</p>}
    </section>
    <section className="panel" aria-labelledby="signatures"><h2 id="signatures">{t('account.signatures')}</h2>
      {e.signatures.length ? <ul className="list">{e.signatures.map((s: Row) => <li key={s.id}>{s.status === 'completed' && s.signerStatus === 'signed' ? <a href={`${path}/signatures/${s.id}/pdf`}>{t('account.download', { name: s.title })}</a> : s.title} · <Status value={s.status} /></li>)}</ul> : <p className="muted">{t('account.none')}</p>}
    </section>
    <ClientBilling billing={e.billing} path={path} accept={planId => p.act(async () => {
      const entityPath = `/entities/${e.clientId}`;
      await call(`${entityPath}/billing/installment-plans/${encodeURIComponent(planId)}/accept`, {});
      p.setEntity(await call(entityPath));
      return t('billing.planAccepted');
    })} />
    <section className="panel" aria-labelledby="preferences"><h2 id="preferences">{t('account.preferences')}</h2>
      <details><summary>{t('sms.settings')}</summary><SmsConsent key={e.clientId} clientId={e.clientId} /></details>
      {e.preferences.marketingEmail ? <><p>{t('account.marketingOn', { email: p.me.email })}</p><button className="quiet" onClick={() => p.act(async () => { p.setEntity(await call(`/entities/${e.clientId}/preferences`, { marketingEmail: false })); })}>{t('account.stopMarketing')}</button></>
        : <p>{t('account.marketingOff')}</p>}
    </section>
  </>;
}

function DocumentRequests({ entity, path, setEntity }: { entity: Row; path: string; setEntity: PageProps['setEntity'] }) {
  const t = useT(), [notice, setNotice] = useState(''), refresh = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const received = async (request: Row) => {
    const attempt = ++refresh.current;
    const updated = await call(`/entities/${entity.clientId}`);
    if (attempt !== refresh.current) return;
    if (document.activeElement?.closest('li')?.id === `document-request-${request.id}`) heading.current?.focus();
    setEntity(current => current?.clientId === entity.clientId ? updated : current);
    setNotice(t('account.documentReceived', { label: request.label }));
  };
  return <section className="panel" aria-labelledby="document-requests">
    <h2 id="document-requests" ref={heading} tabIndex={-1}>{t('account.documentRequests')}</h2>
    <p role="status" className={notice ? 'notice' : 'sr-only'}>{notice}</p>
    {entity.documentRequests.length ? <ul className="list">{entity.documentRequests.map((request: Row) =>
      <DocumentRequest key={request.id} request={request} path={path} reload={() => received(request)} />)}</ul>
      : <p className="muted">{t('account.noDocumentRequests')}</p>}
  </section>;
}

function DocumentRequest({ request, path, reload }: { request: Row; path: string; reload: () => Promise<void> }) {
  const t = useT(), [opened, setOpened] = useState(false);
  return <li id={`document-request-${request.id}`}>
    <strong>{request.label}</strong>
    <p className="muted">{request.title} · {request.period}</p>
    {request.note && <p className="notice">{t('portal.asks', { note: request.note })}</p>}
    <details onToggle={event => { if (event.currentTarget.open) setOpened(true); }}>
      <summary>{t('account.uploadDocument', { label: request.label })}</summary>
      {opened && <PortalUpload path={path} requestId={request.id} reload={reload} />}
    </details>
  </li>;
}
