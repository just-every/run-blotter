// Explicit CSV field mapping and entity-scoped contact groups (IMPORT-001).
import { Buffer } from 'node:buffer';
import { canonicalJson, sha256, type Diagnostic, type SourceBundle, type SourceRecord, type ImportMapping } from '../../modules/import-kit/src/d1/index';
import { contactValues } from '../client-contacts';
import { fieldValue, type FieldDef } from '../profiles';
import { insist, type Data } from '../model';
import { MARKETING_FIELDS, sourceMarketing } from './marketing';
import { clientCsv } from './csv';
import { importTargetId, NAMESPACE } from './client-list';
import { TAXDOME_ACCOUNTS, taxDomeAccounts } from './taxdome-accounts';
import { readKarbonContacts, KARBON_FORMAT } from './karbon';

export const MAPPED_VERSION = 'client-list-v2';
export const KARBON_VERSION = 'karbon-contacts-v1';
export const KARBON_RECORD = 'karbon-entity-contacts';
export const MAPPED_FIELDS = ['client_name','client_id','entity_type','ein','abn','contact_id','contact_name','contact_email','contact_phone','contact_roles','authorized','signer','portal','request_consent','email_consent','consent_note','tags',...MARKETING_FIELDS];
export const bindingId = (sourceId: string) => 'csv:' + sha256(sourceId);
export const mappedIdentity = (version: string, sourceId: string) => version === KARBON_VERSION ? `karbon-contacts\0${sourceId}` : sourceId;
type MappedRow = { line: number; sheet?: string; value: Record<string, string>; decoded?: Record<string, string> };

function readColumns(csv: unknown, defs: FieldDef[], detectFormat = true) {
  insist(typeof csv === 'string' && Buffer.byteLength(csv) <= 1_000_000, 'Choose a CSV of at most 1 MB');
  const parsed = clientCsv(csv);
  const headers = parsed.headers;
  const taxDome = detectFormat ? taxDomeAccounts(headers) : undefined;
  const fields = [...(taxDome ? [] : MAPPED_FIELDS), ...defs.map(d=>'field:'+d.key)];
  const availableHeaders = taxDome ? headers.filter(header => !taxDome.used.includes(header)) : headers;
  const defaults = Object.fromEntries(fields.filter(f=>!MARKETING_FIELDS.includes(f) && availableHeaders.includes(f)).map(f=>[f,f]));
  return { csv, parsed, taxDome, columns: { headers: availableHeaders, fields, defaults, ...(taxDome && { sourceFormat: TAXDOME_ACCOUNTS }) } };
}
export function importColumns(csv: unknown, defs: FieldDef[]) {
  return readColumns(csv, defs).columns;
}
export function mappedSource(raw: unknown, filename: unknown, defs: FieldDef[], choices: unknown) {
  insist(choices && typeof choices==='object' && !Array.isArray(choices), 'Choose a field mapping');
  const selected = Object.entries(choices as Data).filter(([,v])=>v!=='');
  // A caller that explicitly maps client_name still gets the native CSV path.
  const { csv, parsed, taxDome, columns: { headers, fields, sourceFormat } } = readColumns(raw, defs, !selected.some(([key]) => key === 'client_name'));
  insist(selected.every(([k,v])=>fields.includes(k) && typeof v==='string' && headers.includes(v)), 'Mapping must use known fields and CSV headers');
  insist(new Set(selected.map(([,v])=>v)).size===selected.length, 'Map each source column only once');
  const columns = Object.fromEntries(selected) as Record<string,string>;
  insist(taxDome || columns.client_name, 'Map the client name column');
  const name = typeof filename==='string' && filename.trim() ? filename.trim().slice(0,200) : 'clients.csv';
  insist(parsed.rows.length>0 && parsed.rows.length<=2000, 'Import between 1 and 2,000 rows per file');
  insist(!csv.includes('\0'), 'The CSV contains a NUL character');
  const diagnostics: Diagnostic[] = [];
  const ignoredColumns = headers.filter(h=>!Object.values(columns).includes(h));
  if(ignoredColumns.length)diagnostics.push({severity:'warning',code:'UNMAPPED_COLUMNS',message:`Columns kept in the original file only: ${ignoredColumns.join(', ')}`});
  const mapped = readMappedRows(parsed.rows, name, defs, columns, diagnostics, taxDome);
  return { ...mapped, bytes: Buffer.from(csv), name, columns, ignoredColumns, sourceRows: parsed.rows.length, version: MAPPED_VERSION, sourceFormat };
}

export async function karbonSource(workbook: unknown, filename: unknown, defs: FieldDef[]) {
  const parsed = await readKarbonContacts(workbook, filename);
  const columns = Object.fromEntries(['client_name', 'client_id', 'entity_type', 'contact_name', 'contact_first_name', 'contact_last_name', 'contact_email', 'contact_phone'].map(field => [field, field]));
  return { ...parsed, ...readMappedRows(parsed.rows, parsed.name, defs, columns, parsed.diagnostics), columns, version: KARBON_VERSION, sourceFormat: undefined };
}

function readMappedRows(rows: MappedRow[], name: string, defs: FieldDef[], columns: Record<string, string>, diagnostics: Diagnostic[], taxDome?: ReturnType<typeof taxDomeAccounts>) {
  const selected = Object.entries(columns);
  const groups = new Map<string,Data>();
  for(const {line,sheet,value,decoded = value} of rows){
    const fail = (message: string, code = 'BAD_ROW') => diagnostics.push({ severity: 'error', code, message: `${sheet ? `${sheet} row` : 'Row'} ${line}: ${message}`, location: { artifact: name, row: line } });
    const account = taxDome?.read(decoded);
    const v = { ...Object.fromEntries(selected.map(([k,h]) => [k, decoded[h as string].trim()])), ...account?.entity } as Record<string, string>;
    if (account) {
      if (!account.id) fail('TaxDome account id is required');
      if (!['company', 'individual', 'other', ''].includes(account.type)) fail('TaxDome Account Type must be company, individual or other');
      if (!account.type || account.type === 'other') diagnostics.push({ severity: 'warning', code: 'TAXDOME_ACCOUNT_TYPE', message: `Row ${line}: TaxDome's ${account.type || 'blank'} account type imports as business. Check its entity type after import.`, location: { artifact: name, row: line } });
    }
    const clientName=v.client_name, ein=(v.ein??'').replace(/[\s-]/g,''), legacy=(v.abn??'').replace(/\s/g,''), tax=ein||legacy;
    const sourceId=v.client_id||`client:${sha256(canonicalJson([clientName.toLowerCase(),tax]))}`;
    if(!clientName||clientName.length>200)fail('client_name is required (at most 200 characters)');
    if(sourceId.length>200)fail('client_id must be at most 200 characters');
    if(ein&&!/^\d{9}$/.test(ein))fail('ein must be empty or nine digits');
    if(legacy&&!/^\d{11}$/.test(legacy))fail('abn is legacy and must have eleven digits');
    if(ein&&legacy)fail('Supply EIN or legacy ABN, not both');
    const type=v.entity_type||'business'; if(!['individual','business','trust'].includes(type))fail('entity_type must be individual, business or trust');
    const custom:Data={};for(const def of defs){const result=fieldValue(def,v['field:'+def.key]);if('error'in result)fail(result.error);else if(result.value)custom[def.key]=result.value;}
    const tags=[...new Set((account?.tags ?? (v.tags??'').split(';')).map(t=>t.trim().toLowerCase()).filter(Boolean))].sort();
    if(tags.length>20||tags.some(t=>t.length>40))fail('tags: at most twenty tags of forty characters');
    const entity={name:clientName,abn:tax,entity_type:type,fields:JSON.stringify(custom),tags:JSON.stringify(tags)};
    let group=groups.get(sourceId);
    if(!group){group={sourceId,...entity,contacts:[],raw:[],line,...(sheet?{sheet}:{})};groups.set(sourceId,group);}
    else if(canonicalJson(entity)!==canonicalJson(Object.fromEntries(Object.keys(entity).map(k=>[k,group![k]]))))fail('Rows for the same client_id have conflicting entity fields','ENTITY_CONFLICT');
    group.raw.push({line,value});
    const sourceContacts: Record<string, string>[] = account?.contacts ?? [v];
    for (const sourceContact of sourceContacts) {
      if(sourceContact.contact_name||sourceContact.contact_email){
        try{
          const flag=(key:string)=>{const x=sourceContact[key]??'';insist(x===''||x==='true'||x==='false',`${key}: use true or false`);return x==='true';};
          const c=contactValues({name:sourceContact.contact_name,firstName:sourceContact.contact_first_name,lastName:sourceContact.contact_last_name,email:sourceContact.contact_email,phone:sourceContact.contact_phone,roles:(sourceContact.contact_roles??'').split(';').map(r=>r.trim()).filter(Boolean),authorized:flag('authorized'),signer:flag('signer'),portal:flag('portal'),requestConsent:flag('request_consent'),emailConsent:flag('email_consent'),consentNote:sourceContact.consent_note});
          const contactSource=sheet ? c.email || c.phone : sourceContact.contact_id||c.email||'';
          insist(contactSource && contactSource.length<=200,'Supply contact_id or email for each contact');
          const contact={sourceId:contactSource,...c};
          const previous=group.contacts.find((x:Data)=>x.sourceId===contactSource || c.email&&x.email===c.email);
          if(previous){insist(canonicalJson(previous)===canonicalJson(contact),'Repeated contact identity has conflicting values');}
          else group.contacts.push(contact);
          if (MARKETING_FIELDS.some(k => columns[k])) {
            const marketing = { sourceId: contactSource, ...sourceMarketing(sourceContact, c) };
            group.marketing ??= [];
            const prior = group.marketing.find((m:Data) => m.sourceId === contactSource);
            insist(!prior || canonicalJson(prior) === canonicalJson(marketing), 'Repeated contact has conflicting marketing consent');
            if (!prior) group.marketing.push(marketing);
          }
        }catch(error){fail(error instanceof Error?error.message:'Invalid contact');}
      }else if(Object.keys(sourceContact).some(k=>['contact_id','contact_roles','authorized','signer','portal','request_consent','email_consent','consent_note',...MARKETING_FIELDS].includes(k)&&sourceContact[k]))fail('Contact flags require a contact name or email');
    }
  }
  for (const g of groups.values()) if (g.contacts.length > 30) diagnostics.push({ severity: 'error', code: 'BAD_ROW', message: `${g.sheet ? `${g.sheet} row` : 'Row'} ${g.line}: At most thirty contacts per entity`, location: { artifact: name, row: g.line } });
  return {diagnostics,groups:[...groups.values()]};
}
export function mappedBundle(parsed:ReturnType<typeof mappedSource>, values: Map<string,Data>, decisions:Data) {
  const { bytes, version } = parsed, karbon = version === KARBON_VERSION;
  const artifactHash=sha256(bytes), blocked=parsed.diagnostics.some(d=>d.severity==='error');
  const artifact = { name: parsed.name, sha256: artifactHash, size: bytes.length, original: { status: 'available' as const, base64: bytes.toString('base64') } };
  const source: SourceBundle={artifacts:[artifact],diagnostics:parsed.diagnostics,records:parsed.groups.map(g=>{
    const decision = Object.hasOwn(decisions, g.sourceId) ? decisions[g.sourceId] : null;
    // Karbon row positions and repeated cards may change when the same contacts are exported again.
    const payload: SourceRecord['payload'] = karbon ? {
      format: KARBON_FORMAT, clientId: values.get(g.sourceId)!.clientId, name: g.name, type: g.entity_type, fields: g.fields,
      contacts: g.contacts,
    } : {rows:g.raw,mapping:parsed.columns,decision};
    return {namespace:NAMESPACE,kind:karbon ? KARBON_RECORD : 'entity-contacts',sourceId:g.sourceId,payload,payloadHash:sha256(canonicalJson(payload)),artifactHash,location:{artifact:parsed.name,row:g.line}};
  })};
  const mapping:ImportMapping={version,map:r=>blocked?{effects:[],rejection:'Resolve the import errors and duplicate decisions before importing'}:{effects:[{targetKind:'client-bundle',targetId:bindingId(mappedIdentity(version,r.sourceId)),value:values.get(r.sourceId)!}]}};
  return {source,mapping};
}
export { importTargetId };
