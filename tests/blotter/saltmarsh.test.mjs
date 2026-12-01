import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { harness } from './harness.mjs';

const profile = JSON.parse(await readFile(new URL('../../examples/saltmarsh-outdoor/profile.json', import.meta.url), 'utf8'));

test('Saltmarsh uses the client portal, profile fields and recurring work settings', async t => {
  const h = await harness();
  t.after(() => h.close());

  const defaults = await h.json('/client/branding');
  assert.equal(defaults.name, null);
  assert.equal(defaults.accent, null);
  assert.equal(defaults.uploadNote, undefined);
  assert.equal((await h.json('/portal-branding', undefined, h.owner)).uploadNote, '');

  await h.json('/firm', profile.firm, h.owner);
  await h.json('/portal-branding', profile.portalBranding, h.owner);
  await h.json('/portal-branding', { accent: profile.portalBranding.accent }, h.owner);
  const branding = await h.json('/client/branding');
  assert.equal(branding.name, profile.firm.name);
  assert.equal(branding.accent, profile.portalBranding.accent.toLowerCase());
  assert.equal(branding.uploadNote, undefined);
  assert.equal((await h.json('/portal-branding', undefined, h.owner)).uploadNote, profile.portalBranding.uploadNote);

  const older = await h.json('/clients', { name: 'Existing partner', tags: 'wholesale' }, h.owner);
  await h.json('/clients/fields', profile.clientField, h.owner);
  const client = await h.json('/clients', { ...profile.client, tags: 'wholesale' }, h.owner);
  const excluded = await h.json('/clients', { name: 'clientIds', fields: { fulfillment_lane: 'Parcel delivery' } }, h.owner);
  const state = await h.json('/state', undefined, h.owner);
  assert.deepEqual(JSON.parse(state.clients.find(c => c.id === client.id).fields), profile.client.fields);
  assert.deepEqual(JSON.parse(state.clients.find(c => c.id === older.id).fields), {});
  const search = await h.json('/search?type=client&q=Warehouse+pickup', undefined, h.owner);
  assert.deepEqual(search.results.map(result => result.id), [client.id]);

  const filter = '?field=fulfillment_lane&value=Warehouse+pickup';
  assert.deepEqual((await h.json('/clients/segment' + filter, undefined, h.owner)).map(result => result.id), [client.id]);
  const exportPath = '/api/blotter/clients/segment.csv';
  const freshOwner = await h.login('owner@example.test');
  const unconfirmed = await h.send(exportPath + filter, undefined, freshOwner);
  assert.equal(unconfirmed.status, 403);
  assert.equal((await unconfirmed.json()).mfa, 'step-up');

  const reviewerEmail = 'ops-lead@example.test';
  await h.json('/team', { email: reviewerEmail, name: 'Operations lead', role: 'reviewer' }, h.owner);
  await h.json('/team/invite', { email: reviewerEmail }, h.owner);
  const reviewer = await h.login(reviewerEmail);
  await h.stepUp(reviewer);
  assert.equal((await h.send(exportPath + filter, undefined, reviewer)).status, 403);
  await h.json('/portal-branding', undefined, reviewer, 403);
  await h.json('/access/people', { email: reviewerEmail, clientIds: [older.id], readOnly: false }, h.owner);
  assert.deepEqual(await h.json('/clients/segment' + filter, undefined, reviewer), []);
  assert.deepEqual((await h.json('/search?type=client&q=Warehouse+pickup', undefined, reviewer)).results, []);
  await h.json('/access/people', { email: reviewerEmail, clientIds: [older.id, client.id], readOnly: false }, h.owner);
  assert.deepEqual((await h.json('/clients/segment?tag=wholesale&' + filter.slice(1), undefined, reviewer)).map(result => result.id), [client.id]);

  const csv = await h.request(exportPath + filter, undefined, freshOwner);
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8');
  const expectedCsv = '"client_id","client_name","field:fulfillment_lane","blotter_segment_csv_v1"\r\n' +
    `"${client.id}","Casco Bay Guide Service","Warehouse pickup","1"\r\n`;
  assert.equal(await csv.text(), expectedCsv);
  const taggedExport = await h.request(exportPath + '?tag=wholesale', undefined, h.owner);
  assert.match(await taggedExport.text(), /"Existing partner","","1"\r\n/);

  const template = await h.json('/templates', profile.template, h.owner);
  const preparerEmail = 'coordinator@example.test';
  await h.json('/team', { email: preparerEmail, name: 'Warehouse coordinator', role: 'preparer' }, h.owner);
  await h.json('/rules', {
    ...profile.rule, clientId: client.id, templateId: template.id,
    firstPeriod: '2026-12-01', preparerEmail, reviewerEmail,
  }, h.owner);
  await h.scheduled('2026-12-01T12:00:00Z');
  await h.scheduled('2026-12-01T13:00:00Z');
  const { jobs } = await h.json('/state', undefined, h.owner);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].due_date, '2027-01-05');
  assert.equal(jobs[0].due_note, profile.rule.dueNote);

  const reminder = await h.json(`/jobs/${jobs[0].id}/reminders`, {}, h.owner);
  const upload = await h.json(new URL(reminder.portalUrl).pathname);
  assert.equal(upload.practice, profile.firm.name);
  assert.equal(upload.accent, branding.accent);
  assert.equal(upload.uploadNote, profile.portalBranding.uploadNote);
  assert.deepEqual(upload.requests.map(request => request.label), [profile.template.requests]);
  assert.equal(upload.fulfillment_lane, undefined);
  await saltmarshUi(h, freshOwner, new URL(reminder.portalUrl).pathname, expectedCsv);
  const copies = async id => (await h.json(`/clients/${id}/erasure/preview`, undefined, h.owner))
    .externalCopies.filter(copy => copy.source === 'segment-downloads');
  assert.deepEqual((await copies(client.id)).map(copy => copy.count), [3]);
  assert.deepEqual((await copies(older.id)).map(copy => copy.count), [1]);
  assert.deepEqual(await copies(excluded.id), []);
  assert.match((await copies(client.id))[0].holder, /owner@example.test/);
  const detail = await h.json(`/clients/${excluded.id}/detail`, undefined, h.owner);
  await h.json(`/clients/${excluded.id}/lifecycle`, { revision: detail.revision, lifecycle: 'archived' }, h.owner);
  const erasure = await h.json(`/clients/${excluded.id}/erasure/preview`, undefined, h.owner);
  assert.equal(erasure.eligible, true);
  await h.json(`/clients/${excluded.id}/erasure`, { planHash: erasure.planHash, confirm: excluded.name, reason: 'Client requested erasure' }, h.owner);
  assert.deepEqual((await copies(client.id)).map(copy => copy.count), [3]);

  const other = await harness();
  t.after(() => other.close());
  assert.deepEqual(await other.json('/client/branding'), defaults);
  assert.deepEqual((await other.json('/search?type=client&q=Warehouse+pickup', undefined, other.owner)).results, []);
  await other.json(new URL(reminder.portalUrl).pathname, undefined, '', 404);
});

test('Segment CSV imports names and typed values, including spreadsheet escapes and duplicate names', async t => {
  const h = await harness();
  t.after(() => h.close());
  const destination = await harness();
  t.after(() => destination.close());
  const fields = [
    { key: 'balance', label: 'Balance', type: 'number' },
    { key: 'constructor', label: 'Dispatch note', type: 'text' },
  ];
  for (const field of fields) await h.json('/clients/fields', field, h.owner);
  const name = '=1+1';
  const first = { balance: '-12.25', constructor: `'Pickup, "north"\nloading dock` };
  const second = { balance: '-1e-7', constructor: '@Dispatch' };
  await h.json('/clients', { name, fields: first, tags: 'roundtrip' }, h.owner);
  await h.json('/clients', { name, fields: { ...second, balance: '-0.0000001' }, tags: 'roundtrip' }, h.owner);
  const csv = await (await h.request('/api/blotter/clients/segment.csv?tag=roundtrip', undefined, h.owner)).text();
  assert.match(csv, /"'=1\+1","'-12\.25","''Pickup, ""north""\nloading dock"/);
  assert.match(csv, /"'=1\+1","'-1e-7","'@Dispatch"/);
  for (const field of fields) await destination.json('/clients/fields', field, destination.owner);

  const { defaults: mapping } = await destination.json('/import/columns', { csv }, destination.owner);
  assert.deepEqual(Object.keys(mapping).sort(), ['client_id', 'client_name', 'field:balance', 'field:constructor']);
  const legacy = await destination.json('/import/preview', { csv }, destination.owner);
  assert.deepEqual(legacy.summary.errors, []);
  assert.deepEqual(legacy.summary.ignoredColumns, []);
  assert.equal(legacy.clients.length, 2);
  assert.deepEqual(legacy.clients.map(c => JSON.parse(c.fields)).sort(byBalance), [first, second].sort(byBalance));
  const preview = await destination.json('/import/preview', { csv, mapping }, destination.owner);
  assert.deepEqual(preview.summary.errors, []);
  assert.deepEqual(preview.summary.ignoredColumns, []);
  await destination.json('/import/commit', { csv, mapping, fingerprint: preview.fingerprint }, destination.owner);
  const { clients } = await destination.json('/state', undefined, destination.owner);
  assert.deepEqual(clients.map(c => c.name), [name, name]);
  assert.deepEqual(clients.map(c => JSON.parse(c.fields)).sort(byBalance), [first, second].sort(byBalance));
});

async function saltmarshUi(h, owner, portalPath, csv) {
  const browser = await chromium.launch({ headless: true });
  try {
    const staff = await browser.newContext({ ignoreHTTPSErrors: true });
    await staff.addCookies(owner.split('; ').map(cookie => {
      const delimiter = cookie.indexOf('=');
      return { name: cookie.slice(0, delimiter), value: cookie.slice(delimiter + 1), url: h.origin };
    }));
    await h.stepUp(owner);
    const page = await staff.newPage();
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Clients & templates', exact: true }).click();
    const segments = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Segments', exact: true }) });
    await segments.getByLabel('Field', { exact: true }).selectOption('fulfillment_lane');
    await segments.getByLabel('Field value', { exact: true }).fill('Warehouse pickup');
    await segments.getByRole('button', { name: 'Filter clients', exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      segments.getByRole('link', { name: 'Download segment CSV' }).click(),
    ]);
    assert.equal(download.suggestedFilename(), 'client-segment.csv');
    assert.equal(await readFile(await download.path(), 'utf8'), csv);

    const client = await browser.newContext({ ignoreHTTPSErrors: true });
    const portal = await client.newPage();
    await portal.goto(h.origin + '/client');
    await portal.getByText(profile.firm.name, { exact: true }).waitFor();
    assert.equal(await portal.getByText(profile.portalBranding.uploadNote, { exact: true }).count(), 0);
    await portal.goto(h.origin + portalPath);
    await portal.getByRole('banner').getByText(profile.firm.name, { exact: true }).waitFor();
    await portal.getByText(profile.portalBranding.uploadNote, { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
}

const byBalance = (a, b) => Number(a.balance) - Number(b.balance);
