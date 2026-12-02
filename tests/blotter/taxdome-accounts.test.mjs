import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { zipSync } from 'fflate';
import { harness } from './harness.mjs';

const fixture = await readFile(new URL('../../fixtures/taxdome-accounts.csv', import.meta.url));
const filename = 'TaxDome Accounts.csv';
const input = { csv: fixture.toString('utf8'), filename, mapping: {} };
const sourceId = id => `taxdome:account:${id}`;
const sha256 = createHash('sha256').update(fixture).digest('hex');

test('MIGRATE-002 / IMPORT-001 TaxDome Accounts CSV: reviewed mapping, exact replay, isolated practices and undo', async t => {
  const practice = await harness();
  t.after(() => practice.close());
  const other = await harness();
  t.after(() => other.close());
  const request = (op, body, status = 200) => practice.json(`/import/${op}`, body, practice.owner, status);
  const state = () => practice.json('/state', undefined, practice.owner);

  const native = await practice.json('/clients', { name: 'Harbor Street Kitchen' }, practice.owner);
  const foreign = await other.json('/clients', { name: 'Café Wattle, LLC' }, other.owner);
  const foreignBefore = await other.json('/state', undefined, other.owner);
  const before = await state();
  const columns = await request('columns', { csv: input.csv });
  assert.equal(columns.sourceFormat, 'taxdome-accounts');
  const unmapped = await request('preview', input);
  assert.match(unmapped.summary.errors.join('\n'), /Harbor Street Kitchen: choose keep separate or match/);
  assert.equal((await state()).clients.length, before.clients.length);
  assert.deepEqual((await practice.json('/import', undefined, practice.owner)).jobs, []);

  const reviewed = { ...input, decisions: { [sourceId('0007')]: { action: 'create' } } };
  const preview = await request('preview', reviewed);
  assert.deepEqual(preview.summary.errors, []);
  assert.equal(preview.summary.rows, 16);
  assert.equal(preview.summary.clients, 15);
  assert.match(preview.summary.warnings.join('\n'), /Account Type|account type/);
  assert.ok(preview.summary.ignoredColumns.includes('Created At'));
  assert.ok(preview.summary.ignoredColumns.includes('Bills'));
  const accounts = new Map(preview.clients.map(client => [client.sourceId, client]));
  assert.equal(accounts.get(sourceId('CW1')).name, 'Café Wattle, LLC');
  assert.equal(accounts.get(sourceId('SN1')).entity_type, 'individual');
  assert.equal(accounts.get(sourceId('SN1')).contacts.length, 1, 'Repeated rows collapse to one account and contact');
  assert.deepEqual(JSON.parse(accounts.get(sourceId('CW1')).tags), ['bookkeeping', 'monthly, payroll']);
  assert.deepEqual(JSON.parse(accounts.get(sourceId('BT1')).tags), ['bookkeeping']);
  assert.equal(accounts.get(sourceId('HT1')).entity_type, 'business');
  assert.equal(accounts.get(sourceId('DJ1')).contacts.length, 0);
  assert.equal(accounts.get(sourceId('AG1')).contacts[0].name, 'Nico Gale');

  const changedDuplicate = input.csv.replace(/SN1,Sofía Navarro(?=,online[^\n]*\n?$)/, 'SN1,Sofía Navarro & Co.');
  const conflict = await request('preview', { ...reviewed, csv: changedDuplicate });
  assert.match(conflict.summary.errors.join('\n'), /Row 18: .*conflicting entity fields/);
  const missingIdInput = { ...reviewed, csv: input.csv.replace('ML1,', ',') };
  const missingId = await request('preview', missingIdInput);
  assert.match(missingId.summary.errors.join('\n'), /Row 5: TaxDome account id is required/);
  await request('commit', { ...missingIdInput, fingerprint: missingId.fingerprint }, 409);
  await request('commit', { ...reviewed, csv: input.csv.replace('01/08/2025', '01/09/2025'), fingerprint: preview.fingerprint }, 409);

  const committed = await request('commit', { ...reviewed, fingerprint: preview.fingerprint });
  assert.equal(committed.job.state, 'completed');
  const clients = (await state()).clients;
  assert.equal(clients.length, before.clients.length + 15);
  assert.equal(clients.filter(client => client.name === 'Vega Sound').length, 2);
  assert.ok(clients.some(client => client.id === native.id));
  const contactsFor = name => practice.json(`/clients/${clients.find(client => client.name === name).id}/contacts`, undefined, practice.owner);
  const wattle = await contactsFor('Café Wattle, LLC');
  const transport = await contactsFor('Wattle Transport Ltd');
  assert.deepEqual(wattle.map(contact => contact.name), ['Ellis "Eli" Ng', 'Mārama Ng']);
  assert.deepEqual(transport.map(contact => contact.name), ['Ellis "Eli" Ng']);
  assert.notEqual(wattle[0].id, transport[0].id);
  for (const contact of [...wattle, ...transport]) {
    assert.equal(contact.email, '');
    assert.equal(contact.phone, '');
    assert.deepEqual(contact.roles, []);
    for (const field of ['authorized', 'portal', 'signer', 'email_consent', 'request_consent']) assert.equal(contact[field], 0);
  }
  assert.deepEqual(await other.json(`/clients/${foreign.id}/contacts`, undefined, other.owner), []);
  assert.deepEqual((await other.json('/state', undefined, other.owner)).clients, foreignBefore.clients);
  await other.json('/import/status', { id: committed.job.id }, other.owner, 404);

  const replay = await request('preview', input);
  assert.deepEqual(replay.summary.errors, []);
  assert.equal(replay.fingerprint, preview.fingerprint);
  assert.equal((await request('commit', { ...input, fingerprint: replay.fingerprint })).job.id, committed.job.id);
  assert.equal((await state()).clients.length, clients.length);
  const journal = await request('status', { id: committed.job.id });
  assert.equal(journal.originals[0].name, filename);
  assert.equal(journal.originals[0].sha256, sha256);
  assert.deepEqual(Buffer.from(journal.originals[0].original.base64, 'base64'), fixture);

  await practice.json('/team', { email: 'reviewer@example.test', name: 'Reviewer', role: 'reviewer' }, practice.owner);
  await practice.json('/team/invite', { email: 'reviewer@example.test' }, practice.owner);
  const reviewer = await practice.login('reviewer@example.test');
  await practice.json('/import/preview', input, reviewer, 403);
  await practice.json('/import/status', { id: committed.job.id }, reviewer, 403);
  let undo = await request('undo', { id: committed.job.id });
  while (undo.job.state === 'undoing') undo = await request('undo', { id: committed.job.id });
  assert.equal(undo.job.state, 'undone');
  assert.deepEqual((await state()).clients.map(client => client.id), before.clients.map(client => client.id));
});

test('MIGRATE-002 TaxDome Accounts export opens and commits through Move in', async t => {
  const practice = await harness();
  t.after(() => practice.close());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  await context.addCookies(practice.owner.split('; ').map(cookie => {
    const separator = cookie.indexOf('=');
    return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: practice.origin };
  }));
  const page = await context.newPage();
  await page.goto(`${practice.origin}/app`);
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Finish setup' }).click();
  }
  await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Move in', exact: true }).click();
  const download = Buffer.from(zipSync({ [filename]: fixture }));
  const file = page.getByLabel('Client list file');
  await file.setInputFiles({ name: 'TaxDome Accounts.zip', mimeType: 'application/zip', buffer: download });
  await page.getByRole('status').filter({ hasText: 'TaxDome Accounts export detected' }).waitFor();
  const preview = page.getByRole('button', { name: 'Preview (dry run)', exact: true });
  await preview.click();
  await page.getByText('TaxDome Accounts.csv · 16 rows · 15 entities').waitFor();
  await page.getByText('monthly, payroll', { exact: true }).waitFor();
  await page.getByText('Columns kept in the original file only:', { exact: false }).waitFor();

  await file.setInputFiles({ name: 'Invalid ZIP.zip', mimeType: 'application/zip', buffer: Buffer.from(zipSync({ [filename]: fixture, 'other.csv': fixture })) });
  await page.getByText('The ZIP contains multiple CSV files.', { exact: false }).waitFor();
  assert.equal(await preview.isEnabled(), false, 'A failed replacement clears the prior preview and source');
  await file.setInputFiles({ name: 'TaxDome Accounts.zip', mimeType: 'application/zip', buffer: download });
  await page.getByRole('status').filter({ hasText: 'TaxDome Accounts export detected' }).waitFor();
  await preview.click();
  await page.getByText('TaxDome Accounts.csv · 16 rows · 15 entities').waitFor();
  await page.getByRole('button', { name: 'Import these clients', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Import committed.' }).waitFor();
  await page.getByRole('button', { name: 'View journal', exact: true }).click();
  await page.locator('pre').filter({ hasText: sha256 }).waitFor();
});

test('MIGRATE-002 / BASE-001 / ERASURE-002: matched TaxDome accounts keep native rights, erasure withdraws the original and fences stale restore', async t => {
  const h = await harness();
  t.after(() => h.close());
  const restored = await harness();
  t.after(() => restored.close());
  const post = (path, body, status = 200) => h.json(path, body, h.owner, status);
  const archive = async () => {
    const response = await h.request('/api/blotter/backup', undefined, h.owner);
    assert.equal(response.status, 200);
    return response.text();
  };
  const native = await post('/clients', { name: 'Existing Local Account', tags: ['native'] });
  await post('/clients/fields', { key: 'service', label: 'Service tier', type: 'text', required: true });
  const body = {
    filename,
    csv: 'id,Account Name,State,Account Type,Tag #1,Linked contact #1,Service Tier,Linked note #1\r\n'
      + 'match,Existing Local Account,online,company,source,,Standard,Erased TaxDome note\r\n'
      + 'keep,Keep Account,online,company,quarterly,Louisa Chen,Premier,Kept note\r\n',
    mapping: { 'field:service': 'Service Tier' },
    decisions: { [sourceId('match')]: { action: 'match', clientId: native.id } },
  };
  const withoutMapping = await post('/import/preview', { ...body, mapping: {} });
  assert.match(withoutMapping.summary.errors.join('\n'), /Service tier is required/);
  const preview = await post('/import/preview', body);
  assert.deepEqual(preview.summary.errors, []);
  assert.deepEqual(preview.summary.ignoredColumns, ['State', 'Linked note #1']);
  const { job } = await post('/import/commit', { ...body, fingerprint: preview.fingerprint });
  const detail = await post(`/clients/${native.id}/detail`);
  assert.deepEqual(JSON.parse(detail.tags), ['native']);
  const peer = (await post('/state')).clients.find(client => client.name === 'Keep Account');
  assert.deepEqual(JSON.parse(peer.fields), { service: 'Premier' });
  const audit = (await post('/team')).audit.filter(event => event.action === 'client.taxdome_imported');
  assert.deepEqual(audit.map(event => [event.object_id, event.actor, event.detail]).sort(), [
    [native.id, 'owner@example.test', 'TaxDome account matched'],
    [peer.id, 'owner@example.test', 'TaxDome account created'],
  ].sort());
  const old = await archive();
  const original = (await post('/import/status', { id: job.id })).originals[0];
  assert.equal(Buffer.from(original.original.base64, 'base64').toString(), body.csv);

  await post(`/clients/${native.id}/lifecycle`, { lifecycle: 'archived', revision: detail.revision });
  const hold = await post(`/clients/${native.id}/retention`, { scope: 'class', class: 'contact', kind: 'hold', reason: 'Required documents', owner: 'owner@example.test', reviewDate: '2999-01-01' });
  const held = await post(`/clients/${native.id}/erasure/preview`);
  assert.equal(held.eligible, false);
  assert.match(held.blockers.join(' '), /Release the contact hold/);
  await post(`/retention/${hold.id}/release`, { reason: 'Hold ended' });
  const erasure = await post(`/clients/${native.id}/erasure/preview`);
  assert.ok(erasure.erase.some(step => /TaxDome account import/.test(step.label)));
  const receipt = await post(`/clients/${native.id}/erasure`, { planHash: erasure.planHash, confirm: native.name, reason: 'Client requested erasure' });
  assert.equal(receipt.approvedBy, 'owner@example.test');
  assert.ok(receipt.steps.some(step => /TaxDome account import/.test(step.label)));
  const erased = await post('/import/status', { id: job.id });
  assert.equal(erased.job.erasedRecords, 1);
  assert.equal(erased.originals[0].original.status, 'unavailable');
  assert.equal(erased.originals[0].sha256, original.sha256);
  assert.equal((await post(`/clients/${peer.id}/contacts`))[0].name, 'Louisa Chen');
  const reimport = { ...body, decisions: {} };
  const replay = await post('/import/preview', reimport);
  await post('/import/commit', { ...reimport, fingerprint: replay.fingerprint }, 409);

  const latest = await archive();
  assert.match((await restored.json('/restore', { archive: old, journal: latest, confirm: 'RESTORE' }, restored.owner, 409)).error, /erasure/);
  assert.equal((await restored.json('/restore', { archive: latest, journal: latest, confirm: 'RESTORE' }, restored.owner)).phase, 'complete');
  const restoredJournal = await restored.json('/import/status', { id: job.id }, restored.owner);
  assert.equal(restoredJournal.originals[0].original.status, 'unavailable');
  await restored.json('/import/undo', { id: job.id }, restored.owner);
  assert.ok(!(await restored.json('/state', undefined, restored.owner)).clients.some(client => client.id === peer.id));
});

test('Erasure withdraws Karbon and TaxDome origins for a client tied to both', async t => {
  const h = await harness();
  t.after(() => h.close());
  const post = (url, data) => h.json(url, data, h.owner);
  const commit = async data => {
    const preview = await post('/import/preview', data);
    assert.deepEqual(preview.summary.errors, []);
    return (await post('/import/commit', { ...data, fingerprint: preview.fingerprint })).job;
  };
  const workbook = await readFile(new URL('../../fixtures/karbon-contacts.xlsx', import.meta.url), 'base64');
  const karbon = await commit({ format: 'karbon-contacts', workbook, filename: 'contacts.xlsx' });
  const name = 'Wattle & Co., "The Studio" Pty Ltd';
  const client = (await post('/state')).clients.find(row => row.name === name);
  assert.ok(client);
  const taxdome = await commit({
    filename: 'accounts.csv', mapping: {}, decisions: { 'taxdome:account:123': { action: 'match', clientId: client.id } },
    csv: 'id,Account Name,Account Type,State\r\n123,"Wattle & Co., ""The Studio"" Pty Ltd",company,online\r\n',
  });
  const path = '/clients/' + client.id;
  const detail = await post(path + '/detail');
  await post(path + '/lifecycle', { lifecycle: 'archived', revision: detail.revision });
  const preview = await post(path + '/erasure/preview');
  assert.ok(preview.eligible);
  await post(path + '/erasure', { planHash: preview.planHash, confirm: name, reason: 'Client requested erasure' });
  for (const job of [karbon, taxdome]) {
    const status = await post('/import/status', { id: job.id });
    assert.equal(status.job.erasedRecords, 1);
    assert.equal(status.originals[0].original.status, 'unavailable');
  }
});
