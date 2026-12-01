// Matching is a reviewed provenance association, never a change of authority.
import { rows, stmt, insist, text, type Data } from '../model';
import { survivorOf } from '../merges';
import { erasedAddress } from '../erasure-scope';
import { karbonSource, mappedSource, mappedBundle, mappedIdentity, importTargetId, bindingId } from './mapped-source';
import type { FieldDef } from '../profiles';
import { KARBON_FORMAT } from './karbon';

export async function prepareMapped(db:D1Database,body:Data,defs:FieldDef[], marketingActor = ''){
  const karbon = body.format === KARBON_FORMAT;
  const parsed = karbon ? await karbonSource(body.workbook, body.filename, defs) : mappedSource(body.csv,body.filename,defs,body.mapping);
  const choices=body.decisions??{};
  insist(choices && typeof choices==='object'&&!Array.isArray(choices),'Choose duplicate decisions');
  insist(Object.keys(choices).every(k=>parsed.groups.some(g=>g.sourceId===k)),'A duplicate decision references a client absent from the import');
  const reviewedChoices = { ...choices };
  const native=await rows(db,'SELECT id,name,abn,entity_type FROM b_clients WHERE merged_into IS NULL'),values=new Map<string,Data>(),clients:Data[]=[];
  const nativeById = new Map(native.map(row => [row.id, row]));
  const bindingIds = parsed.groups.map(group => bindingId(mappedIdentity(parsed.version, group.sourceId)));
  const bindings = await rows(db, 'SELECT id,value FROM b_client_import_bindings WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(bindingIds));
  const previousByBinding = new Map(bindings.map(row => [row.id, JSON.parse(row.value)]));
  for(const g of parsed.groups){
    const identity = mappedIdentity(parsed.version, g.sourceId), binding = bindingId(identity), targetId = importTargetId(identity);
    if (karbon) g.contacts.sort((a: Data, b: Data) => a.sourceId.localeCompare(b.sourceId));
    const contacts=g.contacts.map((c:Data)=>({...c,id:'csv-contact:'+binding+':'+bindingId(c.sourceId)}));
    const previous=previousByBinding.get(binding);
    const candidates:Data[]=native.filter(n=>(!previous || n.id!==targetId) && (n.name.toLowerCase()===g.name.toLowerCase()||g.abn&&n.abn===g.abn)).map(n=>({...n,reasons:[...(n.name.toLowerCase()===g.name.toLowerCase()?['same name']:[]),...(g.abn&&n.abn===g.abn?['same tax id']:[])]}));
    // A prior reviewed association remains stable on re-import; it is never inferred from email.
    const submitted = Object.hasOwn(choices, g.sourceId) ? choices[g.sourceId] : undefined;
    const reviewed = parsed.sourceFormat ? submitted ?? previous?.reviewedDecision : undefined;
    if (reviewed) reviewedChoices[g.sourceId] = reviewed;
    const decision=(submitted??reviewed)??(previous?{action:previous.mode, ...(previous.mode==='match'?{clientId:previous.clientId}:{})}:null);
    if(decision)insist(['create','match'].includes(decision.action)&&Object.keys(decision).every(k=>['action','clientId'].includes(k)),'Choose create or match for a duplicate');
    const requiresDecision = candidates.length > 0 && !decision;
    if(requiresDecision)parsed.diagnostics.push({severity:'error',code:'DUPLICATE_DECISION',message:`${g.name}: choose keep separate or match an existing entity`});
    let matchRevision='';
    const marketing = (g.marketing ?? []).filter((e:Data) => e.kind !== 'not_granted').map((e:Data) => ({ ...e, contactId: contacts.find((c:Data) => c.sourceId === e.sourceId)?.id }));
    // ERASURE-002: an address that withdrew consent before a client erasure takes only a later opt-in.
    for (const e of marketing) if (e.kind === 'grant' && await erasedAddress(db, e.address, e.actedAt)) parsed.diagnostics.push({ severity: 'error', code: 'ERASED_WITHDRAWAL', message: `${g.name}: a marketing grant is for an address that withdrew consent before a client erasure. Map only an opt-in captured after that erasure.` });
    const mode=decision?.action??'create',clientId=mode==='match'?text(decision.clientId,'Matching client ID',100):targetId;
    if (karbon && previous && (previous.mode !== mode || previous.clientId !== clientId)) parsed.diagnostics.push({severity:'error',code:'EXISTING_SOURCE_BINDING',message:`${g.name}: this Karbon client has a reviewed association. Reconcile it in Clients before choosing a different match.`});
    if(mode==='create'&&!previous&&nativeById.has(clientId))parsed.diagnostics.push({severity:'error',code:'SOURCE_ID_IN_USE',message:`${g.name}: this source client ID already belongs to an earlier client import; choose a provenance-only match or reconcile it in Clients.`});
    const present = nativeById.get(clientId);
    const survivor = present ? { id: present.id, name: present.name } : previous || mode === 'match' || !karbon ? await survivorOf(db, clientId) : null;
    if(mode==='match'){
      const c=survivor&&await stmt(db,'SELECT * FROM b_clients WHERE id=?',survivor.id).first<Data>();
      if(!c||c.lifecycle!=='active'||c.entity_type!==g.entity_type||!candidates.some(n=>n.id===c.id)&&!previous)parsed.diagnostics.push({severity:'error',code:'INVALID_MATCH',message:`${g.name}: select a matching active entity of the same type`});
      else{
        matchRevision=c.revision;
        const existingFields = JSON.parse(c.fields);
        const differing = Object.entries(JSON.parse(g.fields)).filter(([key, value]) => value !== existingFields[key]).map(([key]) => key);
        if (differing.length) parsed.diagnostics.push({ severity: 'warning', code: 'MATCH_FIELDS_UNCHANGED',
          message: `${g.name}: matching keeps the existing fields. These incoming values stay in the original file only: ${differing.map(key => 'field:' + key).join(', ')}` });
        const existing=await rows(db,'SELECT * FROM b_client_contacts WHERE client_id=?',c.id);
        for(const source of contacts){
          const keys=karbon ? ['name','email','phone'].filter(k => source[k]) : Object.keys(source).filter(k=>!['id','sourceId'].includes(k));
          const match=karbon ? existing.find(n=>n.active && keys.every(k=>n[k]===source[k])) : existing.find(n=>source.email?n.email===source.email:n.name===source.name);
          for (const event of marketing.filter((e:Data) => e.sourceId === source.sourceId)) {
            if (event.kind === 'grant') parsed.diagnostics.push({severity:'error',code:'MATCH_MARKETING_GRANT',message:`${g.name}: a provenance-only match never adds marketing grants. Record the contact's evidence through the native consent door.`});
            if (match) event.contactId = match.id;
          }
          if(!match||keys.some(k=>match[k]!==source[k]))parsed.diagnostics.push({severity:'error',code:'CONTACT_MATCH_CONFLICT',message:`${g.name}: contact ${source.name||source.email} does not exactly match this entity. Review it in Clients or keep a separate entity; no permission is imported into the matched record.`});
        }
      }
    }
    const first=contacts.filter((c:Data)=>c.active&&c.authorized&&JSON.parse(c.roles).includes('primary')).sort((a:Data,b:Data)=>a.id.localeCompare(b.id))[0];
    const client={name:g.name,abn:g.abn,contact_name:first?.name??'',contact_email:first?.email??'',source:karbon?'karbon':'client-list',fields:g.fields,tags:g.tags,entity_type:g.entity_type};
    const acceptedMatch = previous && previous.mode === mode && previous.clientId === clientId;
    const attribution = karbon ? { importActor: acceptedMatch ? previous.importActor ?? marketingActor : marketingActor } : parsed.sourceFormat && !previous && marketingActor ? { importedBy: marketingActor } : {};
    const consent = marketing.length ? {marketing, marketingActor} : {};
    const sourceReview = reviewed ? { reviewedDecision: reviewed } : {};
    values.set(g.sourceId,acceptedMatch ? {...previous,client,contacts,...attribution,...consent,...sourceReview} : {mode,clientId,client,contacts,...attribution,...consent,...sourceReview,...(mode==='match'?{matchRevision}:{})});
    const fixedMatch = karbon && acceptedMatch;
    clients.push({...g,contactEmail:first?.email??'',candidates:fixedMatch ? [] : candidates,requiresDecision,decision:decision??{action:'create'},matches:survivor??null});
  }
  if (karbon && !clients.length) parsed.diagnostics.push({ severity: 'error', code: 'NO_KARBON_CLIENTS', message: 'The workbook contains no eligible Karbon clients to import.' });
  const bundle=mappedBundle(parsed,values,reviewedChoices);
  const marketingReview=clients.flatMap(g=>(g.marketing??[]).map((m:Data)=>({...m,client:g.name,contact:g.contacts.find((c:Data)=>c.sourceId===m.sourceId)?.name})));
  return {...bundle,clients,marketing:marketingReview,summary:{clients:clients.length,rows:parsed.sourceRows,ignoredColumns:parsed.ignoredColumns,errors:parsed.diagnostics.filter(d=>d.severity==='error').map(d=>d.message),warnings:parsed.diagnostics.filter(d=>d.severity==='warning').map(d=>d.message)}};
}
