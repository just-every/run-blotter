import {useEffect,useState} from 'react';
import {api,Field,Form,money,Status,when,type Row,type Run} from './common';

/** Native proposals use the same client fields, lists and signature downloads. */
export function EngagementProposals({clientId,client,jobs,principal,run,tick}:{clientId:string;client:Row;jobs:Row[];principal:boolean;run:Run;tick:number}) {
  const [opened,setOpened]=useState(false),[records,setRecords]=useState<Row[]>([]),[current,setCurrent]=useState<Row>(),[amending,setAmending]=useState(false);
  const load=async()=>setRecords(await api(`/clients/${clientId}/engagement-proposals`));
  useEffect(()=>{if(opened)load().catch(e=>run(async()=>{throw e;}));},[clientId,tick,opened]);
  const select=async(id:string)=>{setCurrent(await api(`/engagement-proposals/${id}`));setAmending(false);};
  const terms=amending?current?.proposal.terms:undefined;
  const newScopeAmendment=amending&&current?.status==='completed';
  const scopeAmendment=newScopeAmendment||!!terms?.amends;
  const feeField=scopeAmendment?'additionalFeeCents':'feeCents';
  const eligible=client.contacts.filter((c:Row)=>c.active&&c.authorized&&c.signer&&c.portal&&c.request_consent);
  const save=async(data:Row)=>run(async()=>{
    const body={...data,currency:'USD',[feeField]:Number(data[feeField]),contactIds:[data.signer1,data.signer2],...(amending?{revision:current!.revision}:{})};
    const result=await api(amending?`/engagement-proposals/${current!.id}/amend`:`/jobs/${data.jobId}/engagement-proposals`,body);
    setCurrent(result);setAmending(false);await load();
  },scopeAmendment?'Scope amendment frozen. Review the PDF before sending.':'Proposal version frozen. Review the PDF before sending.');
  const currentTerms=current?.proposal.terms;
  const currentVersion=currentTerms&&!current?.proposal.successor_id;
  const canAmendScope=currentVersion&&current?.status==='completed'&&current.hasSigned
    &&client.lifecycle==='active'&&jobs.some(j=>j.id===current.job_id&&j.status!=='signed_off'&&j.currency==='USD');
  const canReplace=currentVersion&&current?.status!=='completed'&&(current?.status!=='voided'||currentTerms.amends);
  return <details onToggle={event=>{if(event.target===event.currentTarget)setOpened(event.currentTarget.open);}}><summary>Engagement proposals</summary>
    {opened&&<section aria-label="Engagement proposals" className="stack" style={{minWidth:0,overflowWrap:'anywhere'}}>
      <h3>Engagement proposals</h3><p>The principal prepares and sends proposals and scope amendments to two authorized contacts. An amendment's additional fee is approved for invoicing when both contacts sign. Issuing an invoice requires separate approval.</p>
      <ul className="list">{records.map(r=><li key={r.id}><button className="quiet" onClick={()=>run(()=>select(r.id))}>{r.title}</button> · <Status value={r.superseded_by?'superseded':r.status}/></li>)}</ul>
      {current&&<article aria-label="Proposal version" className="record">
        <h3>{current.title}</h3><p><Status value={current.proposal.superseded_by?'superseded':current.status}/> · Version {current.proposal.version} · {current.requester_email} · {when(current.created_at)}</p>
        {currentTerms&&<><p>{currentTerms.scope}</p><p>Exclusions: {currentTerms.exclusions}</p><p>{currentTerms.amends?'Additional fee':'Fee'}: {money(currentTerms.feeCents,'USD')}</p><p>Retainer: {currentTerms.retainerTerms}</p><p>Renewal: {currentTerms.renewalRules}</p><p>Amendment: {currentTerms.amendmentRules}</p></>}
        {currentTerms?.amends&&<p>{current.hasSigned?'Both contacts signed.':'Both contacts must sign before the fee is approved for invoicing.'}</p>}
        <div className="actions"><a href={`/api/blotter/signatures/${current.id}/files/original`}>Frozen letter</a>{current.hasSigned&&<><a href={`/api/blotter/signatures/${current.id}/files/signed`}>Signed letter</a><a href={`/api/blotter/signatures/${current.id}/files/certificate`}>Completion certificate</a></>}{currentTerms?.amends&&<a href={`/api/blotter/signatures/${currentTerms.amends.id}/files/signed`}>Prior signed letter</a>}</div>
        <ul className="list">{current.signers.map((s:Row)=><li key={s.contact_id}>{s.name} · {s.status}{s.signed_at&&` · ${when(s.signed_at)}`}</li>)}</ul>
        {principal&&(canReplace||canAmendScope)&&<div className="actions">
          {['draft','held','declined'].includes(current.status)&&<button onClick={()=>run(async()=>{await api(`/signatures/${current.id}/send`,{revision:current.revision});await select(current.id);await load();},'Signer invitations issued')}>{currentTerms.amends?'Send scope amendment for signatures':'Send proposal for signatures'}</button>}
          <button className="quiet" onClick={()=>setAmending(true)}>{canAmendScope?'Prepare scope amendment':'Amend this version'}</button>
        </div>}
        {current.proposal.superseded_by&&<p>This version cannot accept signatures. Its source and earlier signatures remain in the history.</p>}
        <details><summary>Version history</summary><ul className="list">{current.versions.map((v:Row)=><li key={v.id}><button className="quiet" onClick={()=>run(()=>select(v.id))}>Open version {v.version}</button> · <Status value={v.superseded_by?'superseded':v.status}/></li>)}</ul></details>
        <details><summary>Signing history</summary><ul className="list">{current.events.map((e:Row)=><li key={e.id}>{e.action} · {e.actor} · {when(e.at)} · {e.detail}</li>)}</ul></details>
      </article>}
      {principal&&<details key={amending?current?.id:'new'} open={amending||undefined}><summary>{scopeAmendment?'Amend signed scope':amending?'Amend proposal terms':'Prepare a proposal'}</summary>
        <Form key={amending?current?.id:'new'} label={scopeAmendment?'Freeze scope amendment':amending?'Freeze replacement version':'Freeze proposal version'} submit={save}>
          {amending?<p>{newScopeAmendment?'Describe the scope change and enter the additional fee. The prior signed letter stays available.':'Both contacts must sign the replacement version.'}</p>:<Field label="Proposal work" name="jobId"><select name="jobId" required><option value="">Choose authorized work</option>{jobs.filter(j=>j.status!=='signed_off').map(j=><option key={j.id} value={j.id}>{j.title} · {j.period_label}</option>)}</select></Field>}
          <Field label={scopeAmendment?'Amendment title':'Proposal title'} name="title" value={newScopeAmendment?undefined:terms?.title}/>
          {([['scope',scopeAmendment?'Scope change':'Scope'],['exclusions','Exclusions'],['retainerTerms','Retainer terms'],['renewalRules','Renewal rules'],['amendmentRules','Amendment rules']] as const).map(([name,label])=><Field key={name} label={label} name={name}><textarea name={name} required rows={3} defaultValue={newScopeAmendment&&name==='scope'?'':terms?.[name]??''}/></Field>)}
          <Field label={scopeAmendment?'Additional fee in USD cents':'Fee in USD cents'} name={feeField} type="number" value={newScopeAmendment?undefined:terms?.feeCents}/>
          {[1,2].map(n=><Field key={n} label={`Authorized signer ${n}`} name={`signer${n}`}><select name={`signer${n}`} required defaultValue={amending?current?.signers[n-1]?.contact_id:''}><option value="">Choose a contact</option>{eligible.map((c:Row)=><option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>)}
        </Form>
        {amending&&<button className="quiet" onClick={()=>setAmending(false)}>Cancel amendment</button>}
      </details>}
    </section>}
  </details>;
}
