import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { xeroMoveInput } from '../../scripts/import-xero.mjs';
import { harness } from './harness.mjs';
import { checkXeroCli } from './xero-cli.mjs';

const proof = await xeroMoveInput('fixtures/xero/move-in.json');
const sourceClients = proof.files.flatMap(file => file.Contacts ?? []);
const sourceUsers = proof.files.flatMap(file => file.Users ?? []);
const previewPath = '/import/xero-preview';
const commitPath = '/import/xero-commit';
const nothing = { clients: 0, contacts: 0, staff: 0 };

async function counts(db) {
  const first = await db.prepare(`SELECT
    (SELECT COUNT(*) FROM b_clients) clients,
    (SELECT COUNT(*) FROM b_client_contacts) contacts,
    (SELECT COUNT(*) FROM oa_operators WHERE status='active') staff,
    (SELECT COUNT(*) FROM b_members) members,
    (SELECT COUNT(*) FROM b_invoices) invoices,
    (SELECT COUNT(*) FROM b_files) attachments,
    (SELECT COUNT(*) FROM oa_tokens WHERE kind='invite') invites,
    (SELECT COUNT(*) FROM b_portal_links) links,
    (SELECT COUNT(*) FROM b_marketing_consents) marketing,
    (SELECT COUNT(*) FROM b_audit WHERE action='practice.xero_imported') imports`).first();
  return first;
}

test('Xero accounting exports reconcile every row, activate verified staff silently and replay without writes', async () => {
  const h = await harness({ bindings: { OWNER_EMAIL: 'principal@example.com' } });
  try {
    const before = await counts(h.db);
    const messages = h.mails.length;
    const preview = await h.json(previewPath, proof, h.owner);
    assert.deepEqual(await counts(h.db), before, 'Preview is read-only');
    const expected = {
      clients: { in: sourceClients.length, carried: 118, notCarried: 3 },
      contacts: { in: sourceClients.reduce((n, row) => n + 1 + row.ContactPersons.length, 0), carried: 149, notCarried: 5 },
      staff: { in: sourceUsers.length, carried: 12, notCarried: 2 },
      invoices: { in: 24, carried: 0, notCarried: 24 },
      attachments: { in: 4, carried: 0, notCarried: 4 },
    };
    assert.deepEqual(preview.counts, expected);
    assert.deepEqual(preview.wouldCreate, { clients: 118, contacts: 149, staff: 11 });
    for (const [entity, totals] of Object.entries(expected)) {
      const rows = preview.records.filter(row => row.entity === entity);
      assert.equal(rows.length, totals.in);
      assert.equal(rows.filter(row => row.outcome === 'notCarried' && row.reason).length, totals.notCarried);
      assert.equal(new Set(rows.filter(row => row.outcome === 'carried').map(row => row.targetId)).size, totals.carried);
    }
    assert.match(preview.records.find(row => row.sourceId === sourceClients[4].ContactID && row.entity === 'clients').reason, /maximum 200/);
    assert.match(preview.records.find(row => row.sourceId === sourceClients[5].ContactID && row.entity === 'clients').reason, /privacy/);
    assert.match(preview.records.find(row => row.sourceId === sourceUsers[12].UserID).reason, /no supported active/);
    assert.match(preview.records.find(row => row.sourceId === sourceUsers[13].UserID).reason, /not confirmed/);
    assert.ok(preview.records.some(row => row.fields?.some(field => field.field === 'IncludeInEmails' && /does not authorize/.test(field.reason))));
    assert.ok(preview.records.some(row => row.fields?.some(field => field.field === 'Phones[2]' && /one voice/.test(field.reason))));

    await h.json(previewPath, { files: [] }, '', 401);
    await h.json(commitPath, {}, h.owner, 403);
    await h.stepUp(h.owner);
    await h.json(commitPath, { ...proof, fingerprint: '0'.repeat(64) }, h.owner, 409);
    assert.deepEqual(await counts(h.db), before);
    const applied = await h.json(commitPath, { ...proof, fingerprint: preview.fingerprint }, h.owner);
    assert.deepEqual(applied.records, preview.records);
    assert.deepEqual(applied.created, preview.wouldCreate);
    const after = await counts(h.db);
    assert.deepEqual(after, { ...before, clients: 118, contacts: 149, staff: 12, members: 11, imports: 1 });
    const importedStaff = await h.db.prepare(`SELECT o.id,o.email,o.display_name,o.status,m.name,m.role,m.active
      FROM oa_operators o JOIN b_members m ON m.email=o.email ORDER BY o.email`).all();
    for (const row of importedStaff.results) {
      const source = sourceUsers.find(user => user.EmailAddress === row.email);
      const expectedName = [source.FirstName, source.LastName].join(' ');
      assert.deepEqual([row.display_name, row.status, row.name, row.role, row.active],
        [expectedName, 'active', expectedName, proof.currentStaff[source.UserID], 1]);
      assert.equal(row.id, applied.records.find(record => record.sourceId === source.UserID).targetId);
    }

    const byId = new Map(applied.records.filter(row => row.entity === 'clients' && row.outcome === 'carried').map(row => [row.sourceId, row.targetId]));
    const details = [];
    for (const [source, expectedPhone] of sourceClients.slice(0, 3).map((entry, i) => [entry, '+6125550100' + (i + 1)])) {
      const target = byId.get(source.ContactID);
      const { id, source: provenance, name, lifecycle, fields, contacts } = await h.json(`/clients/${target}/detail`, undefined, h.owner);
      const archived = source.ContactStatus === 'ARCHIVED';
      assert.deepEqual([id, provenance, name, lifecycle, JSON.parse(fields)], [target, 'xero', source.Name, archived ? 'archived' : 'active', {
        xero_contact_id: source.ContactID, xero_account_number: source.AccountNumber, xero_default_currency: 'AUD',
        xero_last_updated: source.UpdatedDateUTC,
        ...(source.Website ? { xero_website: source.Website, xero_contact_code: source.ContactNumber } : {}),
      }]);
      const primary = contacts.find(card => card.roles.includes('primary'));
      assert.deepEqual([primary.name, primary.first_name, primary.last_name, primary.email, primary.phone, primary.active],
        [[source.FirstName, source.LastName].join(' '), source.FirstName, source.LastName, source.EmailAddress, expectedPhone, archived ? 0 : 1]);
      const access = await h.json(`/clients/${id}/portal-access`, undefined, h.owner);
      assert.deepEqual(access.grants, []);
      for (const card of contacts) assert.deepEqual([card.authorized, card.signer, card.portal, card.request_consent, card.email_consent], [0, 0, 0, 0, 0]);
      await h.json(`/client/entities/${id}`, undefined, '', 401);
      details.push({ name, lifecycle, primary });
    }
    const [extra] = (await h.json(`/clients/${byId.get(sourceClients[0].ContactID)}/contacts`, undefined, h.owner))
      .filter(card => card.roles.length === 0);
    assert.deepEqual([extra.name, extra.email, extra.email_consent], ['Māia Rangi', details[1].primary.email, 0]);
    await checkPages(h, details, sourceUsers.slice(1, 3));

    const fresh = await h.json(previewPath, proof, h.owner);
    assert.equal(fresh.fingerprint, preview.fingerprint);
    assert.deepEqual(fresh.wouldCreate, nothing);
    assert.deepEqual((await h.json(commitPath, { ...proof, fingerprint: preview.fingerprint }, h.owner)).created, nothing);
    assert.deepEqual(await counts(h.db), after);
    assert.equal(h.mails.length, messages, 'Import and replay never enqueue mail at the provider');
    const [separateClient, sharedAddress] = [sourceClients[0], sourceUsers[1]];
    const otherTenant = await h.json(previewPath, { organizationId: 'bbbbbbbb-1111-4000-8000-000000000001',
      files: [{ Contacts: [separateClient] }, { Users: [sharedAddress] }],
      currentStaff: { [sharedAddress.UserID]: 'reviewer' } }, h.owner);
    assert.notEqual(otherTenant.records.find(r => r.entity === 'clients').targetId, byId.get(separateClient.ContactID));
    assert.deepEqual(otherTenant.counts.staff, { in: 1, carried: 0, notCarried: 1 });
    for (const user of sourceUsers.slice(1, 3)) {
      const session = await h.login(user.EmailAddress);
      const state = await h.json('/team', undefined, session);
      assert.equal(state.members.length > 0, proof.currentStaff[user.UserID] === 'reviewer');
      const single = { organizationId: proof.organizationId, files: [{ Contacts: [sourceClients[0]] }] };
      await h.json(previewPath, single, session, 403);
      await h.stepUp(session);
      await h.json(commitPath, { ...single, fingerprint: preview.fingerprint }, session, 403);
    }
  } finally {
    await h.close();
  }
});

async function checkPages(h, details, users) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(h.owner.split('; ').map(cookie => {
      const separator = cookie.indexOf('=');
      return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: h.origin };
    }));
    const owner = await context.newPage();
    await owner.goto(h.origin + '/app');
    if (new URL(owner.url()).pathname === '/setup') {
      await owner.getByRole('checkbox').check();
      await owner.getByRole('button', { name: 'Finish setup' }).click();
      await owner.waitForURL('**/app');
    }
    const nav = owner.getByRole('navigation', { name: 'Workspace' });
    await nav.getByRole('button', { name: 'Clients & templates' }).click();
    for (const { name, primary, lifecycle } of details) {
      const row = owner.locator('li').filter({ has: owner.getByText(name, { exact: true }).and(owner.locator('strong')) });
      await row.getByText('Client details and contacts', { exact: true }).click();
      await row.getByText('Edit client', { exact: true }).click();
      await expect(row.getByLabel('Client name', { exact: true })).toHaveValue(name);
      const summary = row.getByText(primary.name + ' · primary · no entity authority' + (lifecycle === 'archived' ? ' · inactive' : ''), { exact: true });
      await summary.click();
      const card = summary.locator('..');
      await expect(card.getByLabel('First name', { exact: true })).toHaveValue(primary.first_name);
      await expect(card.getByLabel('Last name', { exact: true })).toHaveValue(primary.last_name);
      await expect(card.getByLabel('Email', { exact: true })).toHaveValue(primary.email);
      await expect(card.getByLabel('Phone (US or international)', { exact: true })).toHaveValue(primary.phone);
      await expect(card.getByLabel('Portal access', { exact: true })).toHaveValue('false');
      await expect(card.getByLabel('Active contact', { exact: true })).toHaveValue(String(lifecycle === 'active'));
    }
    await nav.getByRole('button', { name: 'Team & safety' }).click();
    for (const user of users) {
      const staff = owner.getByRole('row').filter({ hasText: user.EmailAddress });
      await expect(staff.getByRole('cell', { name: proof.currentStaff[user.UserID], exact: true })).toBeVisible();
      await expect(staff.getByRole('cell', { name: 'active', exact: true })).toBeVisible();
      await expect(staff.getByRole('cell', { name: new RegExp([user.FirstName, user.LastName].join(' ')) })).toBeVisible();
    }

    const customer = await browser.newContext({ ignoreHTTPSErrors: true });
    const publicPage = await customer.newPage();
    await publicPage.goto(h.origin + '/client');
    await expect(publicPage.getByRole('heading', { name: 'Client portal' })).toBeVisible();
    for (const row of [...details, ...users.map(user => ({ name: [user.FirstName, user.LastName].join(' ') }))]) {
      await expect(publicPage.getByText(row.name, { exact: true })).toHaveCount(0);
    }
  } finally {
    await browser.close();
  }
}

test('Xero reviewed commits are atomic and hold competing source and native records', async () => {
  const h = await harness({ bindings: { OWNER_EMAIL: 'principal@example.com' } });
  try {
    const [client] = sourceClients;
    const user = sourceUsers[1];
    const short = { organizationId: proof.organizationId, currentStaff: { [user.UserID]: 'reviewer' },
      files: [{ Contacts: [client, { ...client, Name: 'Conflicting source copy' }] }, { Users: [user] }] };
    const plan = await h.json(previewPath, short, h.owner);
    assert.deepEqual(plan.counts.clients, { in: 2, carried: 0, notCarried: 2 });
    assert.ok(plan.records.filter(r => r.entity === 'clients').every(r => /Conflicting rows/.test(r.reason)));
    await h.json(previewPath, { ...short, files: [{ Accounts: [{ Name: 'Unexpected file' }] }] }, h.owner, 400);
    await h.json('/team', { email: user.EmailAddress, name: 'Existing account', role: 'preparer' }, h.owner);
    await h.json(commitPath, { ...short, fingerprint: plan.fingerprint }, h.owner, 409);
    const safe = { ...short, files: [{ Contacts: [client] }, { Users: [user] }] };
    const review = await h.json(previewPath, safe, h.owner);
    assert.match(review.records.find(r => r.entity === 'staff').reason, /existing destination account/);
    const pair = await Promise.all([
      h.json(commitPath, { ...safe, fingerprint: review.fingerprint }, h.owner),
      h.json(commitPath, { ...safe, fingerprint: review.fingerprint }, h.owner),
    ]);
    assert.deepEqual(pair.map(result => result.created.clients).sort(), [0, 1]);
    const { targetId } = review.records.find(r => r.entity === 'clients');
    const destination = await h.json(`/clients/${targetId}/detail`, undefined, h.owner);
    await h.json(`/clients/${targetId}/lifecycle`, { lifecycle: 'archived', revision: destination.revision }, h.owner);
    const conflict = await h.json(previewPath, safe, h.owner);
    assert.match(conflict.records.find(r => r.entity === 'clients').reason, /Existing destination client differs/);
    assert.deepEqual(conflict.wouldCreate, nothing);
    assert.deepEqual(await counts(h.db), { clients: 1, contacts: 2, staff: 1, members: 1, invoices: 0, attachments: 0, invites: 0, links: 0, marketing: 0, imports: 1 });
  } finally {
    await h.close();
  }
});

test('Xero receipts reflect the source pages and the specific destination without delivering pending mail', async () => {
  const h = await harness();
  const other = await harness();
  try {
    const plain = (id, name) => ({ ContactID: id, Name: name, ContactStatus: 'ACTIVE' });
    const client = plain(sourceClients[0].ContactID, 'North Practice');
    const archived = { ...sourceClients[0], ContactID: sourceClients[1].ContactID, ContactStatus: 'ARCHIVED',
      Name: 'Former Practice', ContactPersons: [{ FirstName: 'Former colleague', EmailAddress: sourceClients[0].EmailAddress }] };
    const attachment = proof.files.find(file => file.Attachments).Attachments;
    const page = { page: 1, pageSize: 3, pageCount: 2, itemCount: 4 };
    const move = { organizationId: proof.organizationId, files: [
      { Contacts: [{ ...client, Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: '' }], Attachments: [attachment[0]] },
        archived, { ...plain(sourceClients[2].ContactID, 'Former identity'), MergedToContactID: client.ContactID }],
        pagination: page },
      { Invoices: [{ InvoiceID: proof.files.find(file => file.Invoices).Invoices[0].InvoiceID, Attachments: [attachment[1]] }] },
      { Users: [{ ...sourceUsers[1], OrganisationRole: 'ADMIN' }, { ...sourceUsers[0], EmailAddress: 'owner@example.test', OrganisationRole: 'REMOVED' }] },
    ], currentStaff: { [sourceUsers[0].UserID]: 'principal', [sourceUsers[1].UserID]: 'reviewer' } };

    const sameName = { ...client, ContactID: sourceClients[6].ContactID, Name: 'Existing native record' };
    await h.json('/clients', { name: sameName.Name }, h.owner);
    const collision = await h.json(previewPath, { organizationId: move.organizationId, files: [{ Contacts: [sameName] }] }, h.owner);
    const possibleMatch = collision.records.find(row => row.entity === 'clients');
    const messages = h.mails.length;
    await h.db.prepare("INSERT INTO b_notifications(id,to_email,kind,summary,delivery,created_at) VALUES('queued-review','owner@example.test','mention','Pending reminder','in-app only',?)")
      .bind(new Date().toISOString()).run();
    const preview = await h.json(previewPath, move, h.owner);
    const phoneContact = { ...client, ContactID: sourceClients[8].ContactID, Name: 'Overseas office', FirstName: 'Ada',
      Phones: [{ PhoneType: 'DEFAULT', PhoneCountryCode: '44', PhoneAreaCode: '020', PhoneNumber: '7946 0555' }] };
    const telephone = { organizationId: move.organizationId, files: [{ Contacts: [phoneContact] }] };
    const phonePreview = await other.json(previewPath, telephone, other.owner);
    await other.json(commitPath, { ...telephone, fingerprint: phonePreview.fingerprint }, other.owner);
    const card = phonePreview.records.find(row => row.entity === 'contacts');
    const savedPhone = await other.db.prepare('SELECT phone FROM b_client_contacts WHERE id=?').bind(card.targetId).first('phone');
    assert.equal(savedPhone, '+442079460555', 'The domestic UK trunk zero is removed when dialing internationally');

    const single = { organizationId: move.organizationId, files: [{ Contacts: [client] }] };
    const local = await h.json(previewPath, single, h.owner);
    const otherPreview = await other.json(previewPath, single, other.owner);
    const applied = await h.json(commitPath, { ...move, fingerprint: preview.fingerprint }, h.owner);
    const replay = await h.json(commitPath, { ...move, fingerprint: preview.fingerprint }, h.owner);
    const { results: archivedCards } = await h.db.prepare('SELECT email,active FROM b_client_contacts WHERE client_id=? ORDER BY id')
      .bind(preview.records.find(r => r.entity === 'clients' && r.sourceId === archived.ContactID).targetId).all();
    const { results: received } = await h.db.prepare("SELECT name FROM b_clients WHERE source='xero' ORDER BY name").all();
    const pageReport = preview.pages?.[0];
    const warnings = { ...single, files: [{ Contacts: [client], Warnings: [] }] };
    const cleanResponse = await h.send('/api/blotter' + previewPath, warnings, h.owner);
    const staleField = await h.json(previewPath, { ...single, files: [{ Contacts: [{ ...archived, AccountNumber: '' }] }] }, h.owner);
    const changed = staleField.records.find(row => row.entity === 'clients');
    assert.deepEqual(received.map(row => row.name), [archived.Name, client.Name]);
    assert.deepEqual(applied.counts.contacts, { in: 2, carried: 2, notCarried: 0 });
    assert.deepEqual(archivedCards.map(row => [row.email, row.active]), [[archived.EmailAddress, 0], [archived.EmailAddress, 0]]);
    assert.deepEqual(applied.records.filter(r => r.entity === 'attachments' && r.outcome === 'notCarried' && r.reason)
      .map(r => r.sourceId), attachment.map(a => a.AttachmentID));
    assert.deepEqual(pageReport, { file: 1, collection: 'Contacts', ...page, rows: 3 });
    assert.equal(cleanResponse.status, 200);
    assert.equal(changed.outcome, 'notCarried');
    assert.ok(changed.reason);
    assert.equal(possibleMatch.outcome, 'notCarried');
    assert.ok(possibleMatch.reason);
    assert.deepEqual(applied.counts.staff, { in: 2, carried: 0, notCarried: 2 });
    assert.notEqual(local.fingerprint, otherPreview.fingerprint);
    await other.json(commitPath, { ...single, fingerprint: local.fingerprint }, other.owner, 409);
    assert.equal(h.mails.length, messages);
    assert.equal(await h.db.prepare("SELECT delivery FROM b_notifications WHERE id='queued-review'").first('delivery'), 'in-app only');
    assert.deepEqual(replay.created, nothing);
    await h.json(previewPath, { ...warnings, files: [{ Contacts: [client], Warnings: [{ Message: 'Source warning' }] }] }, h.owner, 400);
    await checkXeroCli(h, move.organizationId);
  } finally {
    await Promise.all([h.close(), other.close()]);
  }
});
