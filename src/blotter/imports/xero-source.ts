import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index';
import { contactValues } from '../client-contacts';
import { email, Fault, insist, text, type Data } from '../model';
import { fieldValue, type FieldDef } from '../profiles';

export const XERO_MAX_BYTES = 1_000_000;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isObject = (value: unknown): value is Data => !!value && typeof value === 'object' && !Array.isArray(value);
const hasValue = (value: unknown) => Array.isArray(value) ? value.length > 0 :
  isObject(value) ? Object.keys(value).length > 0 : value != null && value !== '';

export const xeroHash = (value: unknown) => sha256(canonicalJson(value));
export function xeroId(organizationId: string, kind: string, sourceId: string) {
  const h = xeroHash([organizationId, kind, sourceId]);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const entities = ['clients', 'contacts', 'staff', 'invoices', 'attachments'] as const;
export type Entity = typeof entities[number];
export type Receipt = {
  entity: Entity; sourceId: string | null; location: string; targetId?: string;
  outcome: 'carried' | 'notCarried'; reason?: string;
  fields?: { field: string; reason: string }[];
};
export type SourceRow = { record: Data; sourceId: string | null; location: string };
const collections = { Contacts: 'ContactID', Users: 'UserID', Invoices: 'InvoiceID', Attachments: 'AttachmentID' } as const;
type Collection = keyof typeof collections;
const metadata = new Set(['Id', 'Status', 'ProviderName', 'DateTimeUTC', 'pagination', 'Warnings']);
type StaffRole = 'principal' | 'reviewer' | 'preparer';
const staffRoles = new Set(['principal', 'reviewer', 'preparer']);

export function xeroSource(body: Data) {
  const organizationId = body.organizationId;
  insist(typeof organizationId === 'string' && uuid.test(organizationId), 'Supply the Xero organization ID (xero-tenant-id)');
  insist(Array.isArray(body.files) && body.files.length > 0 && body.files.length <= 50, 'Supply between 1 and 50 Xero JSON responses');
  const { fingerprint: _fingerprint, ...input } = body;
  insist(Object.keys(input).every(k => ['organizationId', 'files', 'currentStaff'].includes(k)), 'Unknown Xero import input');
  insist(new TextEncoder().encode(JSON.stringify(input)).length <= XERO_MAX_BYTES, 'Xero import exceeds 1 MB', 413);

  const source: Record<Collection, SourceRow[]> = { Contacts: [], Users: [], Invoices: [], Attachments: [] };
  const pages: { file: number; collection: Collection; page: number; pageSize: number; pageCount: number; itemCount: number; rows: number }[] = [];
  function append(kind: Collection, value: unknown, location: string) {
    const record = isObject(value) ? value : {};
    const id = record[collections[kind]];
    source[kind].push({ record, sourceId: typeof id === 'string' && uuid.test(id) ? id.toLowerCase() : null, location });
  }
  let count = 0;
  for (const [index, file] of body.files.entries()) {
    const label = `File ${index + 1}`;
    insist(isObject(file), `${label}: supply a Xero response object`);
    const keys = Object.keys(file).filter(k => !metadata.has(k));
    insist(keys.length === 1 && Object.hasOwn(collections, keys[0]), `${label}: expected one Contacts, Users, Invoices or Attachments collection`);
    const kind = keys[0] as Collection;
    const records = file[kind];
    insist((file.Status === undefined || file.Status === 'OK') && Array.isArray(records), `${label}: expected a successful Xero ${kind} response`);
    insist(file.Warnings === undefined || (Array.isArray(file.Warnings) && !file.Warnings.length),
      `${label}: review the source response warnings before importing`);
    if (file.pagination !== undefined) {
      const paging = file.pagination;
      insist(isObject(paging) && ['page', 'pageSize', 'pageCount', 'itemCount'].every(key => Number.isSafeInteger(paging[key]) && paging[key] >= 0) &&
        paging.page >= 1 && paging.pageSize >= 1, `${label}: invalid Xero pagination`);
      pages.push({ file: index + 1, collection: kind, page: paging.page, pageSize: paging.pageSize,
        pageCount: paging.pageCount, itemCount: paging.itemCount, rows: records.length });
    }
    count += records.length;
    insist(count <= 2_000, 'Xero import exceeds 2,000 top-level rows');
    for (const [rowIndex, value] of records.entries()) {
      const location = `${label} ${kind}[${rowIndex + 1}]`;
      append(kind, value, location);
      if ((kind === 'Contacts' || kind === 'Invoices') && isObject(value) && value.Attachments != null) {
        insist(Array.isArray(value.Attachments), `${location}: expected a Xero attachment list`);
        value.Attachments.forEach((attachment: unknown, i: number) => append('Attachments', attachment, `${location} Attachments[${i + 1}]`));
      }
    }
  }

  const chosen = body.currentStaff ?? {};
  insist(isObject(chosen), 'currentStaff must map confirmed-current Xero UserIDs to Blotter roles');
  const userIds = new Set(source.Users.map(r => r.sourceId));
  const currentStaff = new Map<string, StaffRole>();
  for (const [rawId, role] of Object.entries(chosen)) {
    const id = rawId.toLowerCase();
    insist(userIds.has(id) && !currentStaff.has(id) && staffRoles.has(role), 'Each currentStaff UserID must occur in Users and have one principal, reviewer or preparer role');
    currentStaff.set(id, role);
  }
  return { organizationId: organizationId.toLowerCase(), source, currentStaff, input, pages };
}

export function receipt(entity: Entity, row: Pick<SourceRow, 'sourceId' | 'location'>, reason?: string): Receipt {
  return { entity, sourceId: row.sourceId, location: row.location, outcome: reason ? 'notCarried' : 'carried', ...(reason && { reason }) };
}

export function omitted(record: Data, mapped: string[], reason: string) {
  return Object.keys(record).filter(k => !mapped.includes(k) && hasValue(record[k])).sort().map(field => ({ field, reason }));
}

const profileFields = {
  ContactID: ['xero_contact_id', 'Xero contact ID'],
  ContactNumber: ['xero_contact_code', 'Xero contact code'],
  AccountNumber: ['xero_account_number', 'Xero account number'],
  Website: ['xero_website', 'Xero website'],
  DefaultCurrency: ['xero_default_currency', 'Xero default currency'],
  UpdatedDateUTC: ['xero_last_updated', 'Xero last updated'],
} as const;
export const xeroProfileKeys = Object.values(profileFields).map(([key]) => key);

export function xeroClientProfile(record: Data, existing: Map<string, FieldDef>) {
  const values: Record<string, string> = {};
  const definitions: FieldDef[] = [];
  const issues: NonNullable<Receipt['fields']> = [];
  for (const [field, [key, label]] of Object.entries(profileFields)) {
    if (!hasValue(record[field])) continue;
    const prior = existing.get(key);
    if (prior && (prior.type !== 'text' || prior.label !== label)) {
      issues.push({ field, reason: 'An existing Blotter field with the Xero key has a different definition' });
      continue;
    }
    const definition: FieldDef = prior ?? { key, label, type: 'text', choices: '[]', required: 0 };
    const mapped = typeof record[field] === 'string' ? fieldValue(definition, record[field]) : { error: 'Expected a Xero text value' };
    if ('error' in mapped) issues.push({ field, reason: mapped.error });
    else if (mapped.value) {
      values[key] = mapped.value;
      if (!prior) definitions.push(definition);
    }
  }
  return { values, definitions, issues, mappedFields: Object.keys(profileFields) };
}

/** A repeated page row is counted but cannot create a second record; conflicting copies hold both. */
export function duplicateReasons(records: SourceRow[]) {
  const byId = new Map<string, SourceRow[]>();
  const reasons = new Map<SourceRow, string>();
  for (const row of records) {
    if (!row.sourceId) { reasons.set(row, 'Missing or invalid Xero record ID'); continue; }
    const group = byId.get(row.sourceId) ?? [];
    group.push(row);
    byId.set(row.sourceId, group);
  }
  for (const group of byId.values()) {
    if (group.length < 2) continue;
    const first = xeroHash(group[0].record);
    if (group.some(row => xeroHash(row.record) !== first)) {
      for (const row of group) reasons.set(row, 'Conflicting rows have the same Xero ID');
    } else {
      for (const row of group.slice(1)) reasons.set(row, 'Repeated copy of an earlier Xero row');
    }
  }
  return reasons;
}

function contactPhone(raw: unknown): { phone: string; issues: NonNullable<Receipt['fields']> } {
  if (!hasValue(raw)) return { phone: '', issues: [] };
  const fields: NonNullable<Receipt['fields']> = [];
  if (!Array.isArray(raw)) return { phone: '', issues: [{ field: 'Phones', reason: 'Expected a Xero phone list' }] };
  let phone = '';
  for (const type of ['DEFAULT', 'MOBILE', 'DDI', 'FAX']) {
    for (const [index, entry] of raw.entries()) {
      if (!isObject(entry) || entry.PhoneType !== type || !hasValue(entry.PhoneNumber)) continue;
      const field = `Phones[${index + 1}]`;
      if (phone || type === 'FAX') {
        fields.push({ field, reason: 'Blotter has one voice phone field on the contact card' });
        continue;
      }
      const part = (key: string) => typeof entry[key] === 'string' ? entry[key].replace(/[\s().-]/g, '') : '';
      const country = part('PhoneCountryCode').replace(/^\+/, '');
      const number = part('PhoneNumber');
      const area = part('PhoneAreaCode');
      const local = area + number;
      let candidate = number.startsWith('+') ? number : '';
      if (!candidate && country) {
        // AU and UK drop the national trunk zero. Italy retains a leading zero.
        if (country === '61' || country === '44') candidate = '+' + country + local.replace(/^0/, '');
        else if (!local.startsWith('0') || country === '39') candidate = '+' + country + local;
      }
      if (/^\+[1-9]\d{7,14}$/.test(candidate)) phone = candidate;
      else fields.push({ field, reason: 'No unambiguous international phone number' });
    }
  }
  raw.forEach((entry, index) => {
    if (!isObject(entry) || (hasValue(entry.PhoneNumber) && !['DEFAULT', 'MOBILE', 'DDI', 'FAX'].includes(entry.PhoneType))) {
      fields.push({ field: `Phones[${index + 1}]`, reason: 'Unrecognized Xero phone' });
    }
  });
  return { phone, issues: fields };
}

export type ContactCard = {
  id: string; client_id: string; name: string; first_name: string; last_name: string;
  email: string; phone: string; roles: string; active: number;
};
export function xeroCards(organizationId: string, row: SourceRow, clientId: string | undefined, blocked?: string) {
  const { record, location, sourceId } = row;
  const cards: { report: Receipt; value?: ContactCard }[] = [];
  const phones = contactPhone(record.Phones);
  const people = record.ContactPersons;
  const primary = { FirstName: record.FirstName, LastName: record.LastName, EmailAddress: record.EmailAddress };
  const inputs = [
    ...(Object.values(primary).some(hasValue) || phones.phone || phones.issues.length ? [{ person: primary, suffix: 'primary' }] : []),
    ...(Array.isArray(people) ? people.map((person, i) => ({ person, suffix: `ContactPersons[${i + 1}]` })) :
      hasValue(people) ? [{ person: people, suffix: 'ContactPersons' }] : []),
  ];
  const seen = new Set<string>();
  for (const { person, suffix } of inputs) {
    const main = suffix === 'primary';
    const ref = { location: `${location} ${suffix}`, sourceId: sourceId ? `${sourceId}/${suffix}` : null };
    const report = receipt('contacts', ref);
    try {
      if (blocked) throw new Fault(`Parent client was not carried: ${blocked}`);
      insist(isObject(person) && clientId, 'Expected a Xero contact person');
      const values = contactValues({ firstName: person.FirstName, lastName: person.LastName,
        email: person.EmailAddress, phone: main ? phones.phone : '', roles: main ? ['primary'] : [],
        active: record.ContactStatus === 'ACTIVE' });
      insist(!values.active || !values.email || !seen.has(values.email), 'Another card for this client uses the same email; Blotter requires a unique email per active client contact');
      if (values.email) seen.add(values.email);
      const fields = omitted(person, ['FirstName', 'LastName', 'EmailAddress', 'IncludeInEmails'], 'No equivalent field on a Blotter contact card');
      if (hasValue(person.IncludeInEmails)) fields.push({ field: 'IncludeInEmails', reason: 'Xero accounting email-copy preference does not authorize Blotter messages or portal access' });
      if (main) fields.push(...phones.issues);
      if (fields.length) report.fields = fields;
      const { name, first_name, last_name, email: address, phone, roles, active } = values;
      report.targetId = xeroId(organizationId, 'contact', ref.sourceId!);
      cards.push({ report, value: { id: report.targetId, client_id: clientId, name, first_name, last_name, email: address, phone, roles, active } });
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      const refused = receipt('contacts', ref, error.message);
      if (main && phones.issues.length) refused.fields = phones.issues;
      cards.push({ report: refused });
    }
  }
  return cards;
}

export function xeroStaff(row: SourceRow, role: StaffRole | undefined, ownerEmail: string) {
  const { record } = row;
  insist(role, 'Current accepted membership and a Blotter role were not confirmed');
  const address = email(record.EmailAddress);
  insist(['STANDARD', 'FINANCIALADVISER'].includes(record.OrganisationRole),
    'This Xero role has no supported active practitioner equivalent');
  if (role === 'principal') {
    insist(address === ownerEmail, 'Only the existing installation principal can match the principal role');
  } else {
    insist(address !== ownerEmail, 'The existing principal must be mapped as principal');
    insist(role !== 'reviewer' || record.OrganisationRole === 'FINANCIALADVISER',
      'This Xero role does not support mapping to reviewer');
  }
  insist([record.FirstName, record.LastName].every(part => part == null || typeof part === 'string'), 'Expected Xero staff name strings');
  const name = text([record.FirstName, record.LastName].filter((part): part is string => typeof part === 'string').join(' '), 'Staff name', 100);
  return { name, email: address, role };
}
