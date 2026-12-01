import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { harness } from './harness.mjs';

const profile = JSON.parse(await readFile(new URL('../../examples/saltmarsh-outdoor/profile.json', import.meta.url), 'utf8'));

test('Saltmarsh uses the client portal, profile fields and recurring work settings', async t => {
  const h = await harness();
  t.after(() => h.close());

  const defaults = await h.json('/client/branding');
  assert.equal(defaults.name, null);
  assert.equal(defaults.accent, null);
  assert.equal(defaults.uploadNote, '');

  await h.json('/firm', profile.firm, h.owner);
  await h.json('/portal-branding', profile.portalBranding, h.owner);
  await h.json('/portal-branding', { accent: profile.portalBranding.accent }, h.owner);
  const branding = await h.json('/client/branding');
  assert.equal(branding.name, profile.firm.name);
  assert.equal(branding.accent, profile.portalBranding.accent.toLowerCase());
  assert.equal(branding.uploadNote, profile.portalBranding.uploadNote);

  const older = await h.json('/clients', { name: 'Existing partner', tags: 'wholesale' }, h.owner);
  await h.json('/clients/fields', profile.clientField, h.owner);
  const client = await h.json('/clients', { ...profile.client, tags: 'wholesale' }, h.owner);
  await h.json('/clients', { name: 'Other outfitter', fields: { fulfillment_lane: 'Parcel delivery' } }, h.owner);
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

  const csv = await h.request(exportPath + filter, undefined, freshOwner);
  assert.equal(csv.status, 200);
  assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal(await csv.text(), '"client_name","field:fulfillment_lane"\r\n"Casco Bay Guide Service","Warehouse pickup"\r\n');
  const taggedExport = await h.request(exportPath + '?tag=wholesale', undefined, h.owner);
  assert.match(await taggedExport.text(), /"Existing partner",""\r\n/);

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
});
