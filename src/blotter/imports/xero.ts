import { atomic, audit, Fault, guard, human, insist, need, now, stmt, text, type Actor, type Data } from '../model';
import {
  duplicateReasons, entities, omitted, receipt, xeroCards, xeroClientProfile, xeroHash, xeroId, xeroProfileKeys, xeroSource, xeroStaff,
  type ContactCard, type Receipt, type SourceRow,
} from './xero-source';

import type { FieldDef } from '../profiles';

const VERSION = 'xero-accounting-json-v1';
type Client = { id: string; name: string; lifecycle: 'active' | 'archived'; fields: Record<string, string> };
type Staff = { id: string; email: string; name: string; role: 'reviewer' | 'preparer' };

function attempt<T>(map: () => T): { value: T; reason?: never } | { value?: never; reason: string } {
  try { return { value: map() }; }
  catch (error) {
    if (!(error instanceof Fault)) throw error;
    return { reason: error.message };
  }
}

async function planXero(db: D1Database, actor: Actor, body: Data) {
  const { source, organizationId, currentStaff, input, pages } = xeroSource(body);
  const records: Receipt[] = [];
  const clients: Client[] = [];
  const cards: ContactCard[] = [];
  const staff: Staff[] = [];
  const fieldsToCreate = new Map<string, FieldDef>();
  const clientRows = duplicateReasons(source.Contacts);
  const userRows = duplicateReasons(source.Users);
  const staffChoice = (row: SourceRow) => row.sourceId ? currentStaff.get(row.sourceId) : undefined;
  const people = source.Users.map(row => {
    const reason = userRows.get(row);
    const result = reason ? { value: undefined, reason } : attempt(() => xeroStaff(row, staffChoice(row), actor.email));
    return { row, ...result };
  });
  const emailIds = new Map<string, Set<string>>();
  for (const { record, sourceId } of source.Users) {
    if (!sourceId || typeof record.EmailAddress !== 'string') continue;
    const address = record.EmailAddress.trim().toLowerCase();
    const ids = emailIds.get(address) ?? new Set();
    ids.add(sourceId);
    emailIds.set(address, ids);
  }

  const clientId = (row: SourceRow) => xeroId(organizationId, 'client', row.sourceId!);
  const staffId = (row: SourceRow) => xeroId(organizationId, 'staff', row.sourceId!);
  const ids = JSON.stringify(source.Contacts.filter(row => !clientRows.has(row)).map(clientId));
  const names = JSON.stringify(source.Contacts.flatMap(({ record }) => typeof record.Name === 'string' ? [record.Name.trim()] : []));
  const memberships = JSON.stringify(people.flatMap(({ row, value }) => value ? [{ id: staffId(row), email: value.email }] : []));
  // SQL observes the exact native records used by the plan. Reuse it inside the write batch.
  const observe = `SELECT json_object(
    'clients', json(COALESCE((SELECT json_group_array(json(item)) FROM (
      SELECT json_object('id',id,'name',name,'lifecycle',lifecycle,'source',source,'merged_into',merged_into,'erased_at',erased_at,'fields',json(fields)) item
      FROM b_clients WHERE id IN (SELECT value FROM json_each(?1)) ORDER BY id)), '[]')),
    'possibleMatches', json((SELECT json_group_array(name) FROM (
      SELECT DISTINCT name FROM b_clients WHERE merged_into IS NULL AND erased_at IS NULL AND source<>'xero'
      AND name COLLATE NOCASE IN (SELECT value FROM json_each(?4)) ORDER BY name))),
    'cards', json(COALESCE((SELECT json_group_array(json(item)) FROM (
      SELECT json_object('id',id,'client_id',client_id,'name',name,'first_name',first_name,'last_name',last_name,'email',email,'phone',phone,'roles',roles,'active',active)
      item FROM b_client_contacts WHERE client_id IN (SELECT value FROM json_each(?1)) ORDER BY id)), '[]')),
    'members', json(COALESCE((SELECT json_group_array(json(item)) FROM (
      SELECT json_object('email',m.email,'name',m.name,'role',m.role,'active',m.active) item FROM b_members m
      WHERE m.email IN (SELECT json_extract(value,'$.email') FROM json_each(?2)) ORDER BY m.email)), '[]')),
    'operators', json(COALESCE((SELECT json_group_array(json(item)) FROM (
      SELECT json_object('email',email,'id',id,'name',display_name,'role',role,'status',status) item FROM oa_operators
      WHERE id IN (SELECT json_extract(value,'$.id') FROM json_each(?2))
      OR email IN (SELECT json_extract(value,'$.email') FROM json_each(?2)) ORDER BY id)), '[]')),
    'occupied', json(COALESCE((SELECT json_group_array(email) FROM (
      SELECT email FROM b_access_members WHERE email IN (SELECT json_extract(value,'$.email') FROM json_each(?2))
      UNION SELECT email FROM b_access_delegations WHERE email IN (SELECT json_extract(value,'$.email') FROM json_each(?2))
      ORDER BY email)), '[]')),
    'fields', json(COALESCE((SELECT json_group_array(json(item)) FROM (
      SELECT json_object('key',key,'type',type,'label',label,'choices',choices,'required',required) item FROM b_client_fields
      WHERE required=1 OR key IN (SELECT value FROM json_each(?3)) ORDER BY key)), '[]'))) AS snapshot`;
  const profileKeys = JSON.stringify(xeroProfileKeys);
  const snapshot = (await stmt(db, observe, ids, memberships, profileKeys, names).first<string>('snapshot'))!;
  const prior = JSON.parse(snapshot) as Record<'clients' | 'cards' | 'members' | 'operators', Data[]> & { occupied: string[]; possibleMatches: string[]; fields: FieldDef[] };
  const byClient = new Map(prior.clients.map(client => [client.id, client]));
  const possibleMatches = new Set(prior.possibleMatches.map(name => name.toLowerCase()));
  const byCard = new Map(prior.cards.map(card => [card.id, card]));
  const byMember = new Map(prior.members.map(member => [member.email, member]));
  const byOperator = new Map(prior.operators.map(operator => [operator.email, operator]));
  const byOperatorId = new Map(prior.operators.map(operator => [operator.id, operator]));
  const occupied = new Set(prior.occupied);
  const fieldDefs = new Map(prior.fields.map(field => [field.key, field]));

  for (const row of source.Contacts) {
    const { record } = row;
    const invalid = clientRows.get(row);
    const profile = xeroClientProfile(record, fieldDefs);
    const mapped = invalid ? { reason: invalid } : attempt<Client>(() => {
      const name = text(record.Name, 'Xero contact name', 200);
      const status = record.ContactStatus;
      insist(!record.MergedToContactID, 'Xero merged this identity into another contact. Import the surviving client.');
      insist(status !== 'GDPRREQUEST', 'Xero marks this contact for privacy handling; importing it could restore data pending erasure');
      insist(status === 'ACTIVE' || status === 'ARCHIVED', 'Xero contact status has no safe active or archived Blotter equivalent');
      return { id: clientId(row), name, lifecycle: status === 'ARCHIVED' ? 'archived' : 'active', fields: profile.values };
    });
    const client = mapped.value;
    const existing = client && byClient.get(client.id);
    let reason = mapped.reason;
    if (client && existing && (existing.source !== 'xero' || existing.merged_into || existing.erased_at ||
      existing.name !== client.name || existing.lifecycle !== client.lifecycle ||
      xeroProfileKeys.some(key => existing.fields[key] !== client.fields[key]))) {
      reason = 'Existing destination client differs, was merged, or was erased. Reconcile it in Blotter before moving this row.';
    }
    if (client && !existing && possibleMatches.has(client.name.toLowerCase())) {
      reason = 'A destination client from another source has the same name. Reconcile the possible duplicate before importing.';
    }
    if (client && !existing && !reason) {
      const missing = prior.fields.filter(field => field.required && !Object.hasOwn(client.fields, field.key));
      if (missing.length) reason = 'Destination requires client fields with no value in this import: ' + missing.map(field => field.key).join(', ');
    }
    const report = receipt('clients', row, reason);
    if (client && !reason) {
      report.targetId = client.id;
      if (!existing) {
        clients.push(client);
        for (const definition of profile.definitions) fieldsToCreate.set(definition.key, definition);
      }
      const fields = omitted(record, ['Name', 'ContactStatus', 'FirstName', 'LastName', 'EmailAddress', 'Phones', 'ContactPersons', 'Attachments', 'HasAttachments', ...profile.mappedFields],
        'No equivalent field is mapped to a Blotter practice client');
      fields.push(...profile.issues);
      if (record.HasAttachments === true && !record.Attachments?.length) fields.push({ field: 'HasAttachments', reason: 'The contact response contains a flag, without file IDs or file bytes. Supply the Attachments response for item counts.' });
      if (fields.length) report.fields = fields;
    }
    records.push(report);
    for (const card of xeroCards(organizationId, row, client?.id, reason)) {
      const item = card.value;
      const saved = item && byCard.get(item.id);
      if (item && existing && (!saved || Object.keys(item).some(key => saved[key] !== item[key as keyof ContactCard]))) {
        records.push(receipt('contacts', card.report, 'Contact card differs or is missing on an existing destination client. Existing contact details and grants were left intact.'));
      } else {
        records.push(card.report);
        if (item && !existing) cards.push(item);
      }
    }
  }

  for (const { row, value, reason: invalid } of people) {
    let reason = invalid;
    let targetId;
    if (value) {
      const { name, email, role } = value;
      const operator = byOperator.get(email), member = byMember.get(email), importedId = staffId(row);
      if ((emailIds.get(email)?.size ?? 0) > 1) {
        reason = 'Different Xero users have the same normalized email';
      } else if (role === 'principal') {
        if (operator?.id !== actor.id || operator.role !== 'owner' || operator.status !== 'active') {
          reason = 'The matching destination principal is unavailable';
        } else {
          targetId = actor.id;
        }
      } else if (operator || member || byOperatorId.has(importedId) || occupied.has(email)) {
        if (operator?.id === importedId && operator.status === 'active' && operator.role === 'member' &&
          member?.active === 1 && member.name === name && operator.name === name && member.role === role) {
          targetId = importedId;
        } else {
          reason = 'An existing destination account, membership or access record conflicts. No account was activated or changed.';
        }
      } else {
        targetId = importedId;
        staff.push({ id: importedId, name, email, role });
      }
    }
    const report = receipt('staff', row, reason);
    if (targetId && value) {
      report.targetId = targetId;
      const fields = omitted(row.record, ['UserID', 'EmailAddress', 'FirstName', 'LastName', 'OrganisationRole', 'IsSubscriber'],
        'No equivalent field is mapped to a Blotter staff account');
      if (row.record.IsSubscriber === true) fields.push({ field: 'IsSubscriber', reason: 'Xero subscription ownership conveys no Blotter billing or marketing authority' });
      if (value.role === 'principal' && value.name !== byOperator.get(value.email)?.name) {
        fields.push({ field: 'FirstName, LastName', reason: 'The existing principal name is kept as configured in Blotter' });
      }
      if (fields.length) report.fields = fields;
    }
    records.push(report);
  }

  for (const [entity, list, reason] of [
    ['invoices', source.Invoices, 'Accounting invoice or bill history has no lossless Blotter practice billing import. Keep it in the accounting archive.'],
    ['attachments', source.Attachments, 'Xero attachment response contains metadata and a protected URL, without the file bytes or a Blotter document assignment.'],
  ] as const) {
    const duplicate = duplicateReasons(list);
    for (const row of list) records.push(receipt(entity, row, duplicate.get(row) ?? reason));
  }

  const counts = Object.fromEntries(entities.map(entity => [entity, { in: 0, carried: 0, notCarried: 0 }])) as
    Record<Receipt['entity'], { in: number; carried: number; notCarried: number }>;
  for (const record of records) {
    counts[record.entity].in++;
    counts[record.entity][record.outcome]++;
  }
  const review = { version: VERSION, fingerprint: xeroHash([VERSION, actor.id, input, records]), counts, records, pages };
  return { review, clients, cards, staff, fieldsToCreate, organizationId, observe, ids, memberships, profileKeys, names, snapshot };
}

export async function xeroImport(db: D1Database, actor: Actor, op: 'preview' | 'commit', body: Data) {
  need(actor, 'owner');
  human(actor);
  const plan = await planXero(db, actor, body);
  const { review, clients, cards, staff } = plan;
  const created = { clients: clients.length, contacts: cards.length, staff: staff.length };
  if (op === 'preview') return { ...review, wouldCreate: created };
  insist(body.fingerprint === review.fingerprint, 'The Xero input or destination changed since preview. Review it again before committing.', 409);
  if (!clients.length && !cards.length && !staff.length) return { ...review, created };

  const at = now(), clientData = JSON.stringify(clients), contactData = JSON.stringify(cards), staffData = JSON.stringify(staff);
  // Shift the numbered read bindings by one for guard's own key parameter.
  const observation = plan.observe.replace(/\?(\d+)/g, (_, index) => '?' + (Number(index) + 1));
  const [check, release] = guard(db, `(${observation})=?6`, plan.ids, plan.memberships, plan.profileKeys, plan.names, plan.snapshot);
  const writes = [...plan.fieldsToCreate.values()].map(field => stmt(db, `INSERT INTO b_client_fields(key,label,type,choices,required,created_by,created_at)
    VALUES(?,?,?,?,?,?,?)`, field.key, field.label, field.type, field.choices, field.required, actor.email, at));
  if (clients.length) writes.push(stmt(db, `INSERT INTO b_clients(id,name,source,revision,created_at,lifecycle,archived_at,archived_by,fields)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.name'),'xero',lower(hex(randomblob(16))),?2,
    json_extract(value,'$.lifecycle'),CASE WHEN json_extract(value,'$.lifecycle')='archived' THEN ?2 END,
    CASE WHEN json_extract(value,'$.lifecycle')='archived' THEN ?3 END, json_extract(value,'$.fields') FROM json_each(?1)`, clientData, at, actor.email));
  if (cards.length) writes.push(stmt(db, `INSERT INTO b_client_contacts(id,client_id,name,first_name,last_name,email,phone,roles,active,revision,created_by,created_at,updated_by,updated_at)
    SELECT json_extract(value,'$.id'),json_extract(value,'$.client_id'),json_extract(value,'$.name'),json_extract(value,'$.first_name'),
    json_extract(value,'$.last_name'),json_extract(value,'$.email'),json_extract(value,'$.phone'),json_extract(value,'$.roles'),
    json_extract(value,'$.active'),lower(hex(randomblob(16))),?2,?3,?2,?3 FROM json_each(?1)`, contactData, actor.email, at));
  if (staff.length) writes.push(
    stmt(db, `INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
      SELECT json_extract(value,'$.id'),json_extract(value,'$.email'),json_extract(value,'$.name'),'member','active',? FROM json_each(?)`, Date.now(), staffData),
    stmt(db, `INSERT INTO b_members(email,name,role,active)
      SELECT json_extract(value,'$.email'),json_extract(value,'$.name'),json_extract(value,'$.role'),1 FROM json_each(?)`, staffData),
    stmt(db, `INSERT INTO b_access_members(email)
      SELECT json_extract(value,'$.email') FROM json_each(?) WHERE EXISTS(SELECT 1 FROM b_access_policy WHERE id=1)`, staffData),
  );
  try {
    await atomic(db, actor, [check, ...writes,
      audit(db, actor, 'practice.xero_imported', plan.organizationId, JSON.stringify({ fingerprint: review.fingerprint, counts: review.counts, created })),
      release]);
  } catch (error) {
    if (!(error instanceof Fault) || error.status !== 409) throw error;
    const current = await planXero(db, actor, body);
    if (current.review.fingerprint !== review.fingerprint || current.clients.length || current.cards.length || current.staff.length) throw error;
    // An identical commit won the race. Recheck that this actor can still write.
    await atomic(db, actor, []);
    return { ...current.review, created: { clients: 0, contacts: 0, staff: 0 } };
  }
  return { ...review, created };
}
