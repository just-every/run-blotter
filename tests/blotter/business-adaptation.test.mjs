import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { harness } from './harness.mjs';

const example = JSON.parse(await readFile(new URL('../../examples/harbour-and-vine/business.json', import.meta.url), 'utf8'));

test('a business can brand supplier communications and carry a delivery site through client creation, list, search and export', async () => {
  const h = await harness();
  try {
    const staff = [
      { name: 'Venue manager', email: 'manager@example.test', role: 'preparer' },
      { name: 'Accounts lead', email: 'accounts@example.test', role: 'reviewer' },
    ];
    for (const member of staff) {
      await h.json('/team', member, h.owner);
      await h.json('/team/invite', { email: member.email }, h.owner);
    }
    const [preparer, reviewer] = await Promise.all(staff.map(member => h.login(member.email)));
    assert.deepEqual(await h.json('/client/branding'), { logo: null, accent: null, displayName: null, welcomeMessage: null });
    await h.json('/portal-branding', example.portalBranding, reviewer, 403);
    const brand = await h.json('/portal-branding', example.portalBranding, h.owner);
    assert.deepEqual(await h.json('/client/branding'), { logo: null, ...example.portalBranding, accent: '#6d2948' });
    assert.deepEqual(await h.json('/portal-branding', { removeLogo: true }, h.owner), brand, 'Logo edits preserve presentation');
    await h.json('/firm', { name: brand.displayName }, h.owner);
    const message = await h.json('/messages/templates', example.reminderTemplate, h.owner);

    await h.json('/clients', { name: '=Old supplier' }, h.owner);
    await h.json('/clients/fields', example.clientField, reviewer);
    await h.json('/clients', { name: 'Invalid site', fields: { delivery_site: 'Brunswick' } }, h.owner, 400);
    const suppliers = [];
    for (const input of example.suppliers) suppliers.push(await h.json('/clients', input, h.owner));
    const [fitzroy] = suppliers;
    const state = await h.json('/state', undefined, h.owner);
    assert.deepEqual(state.fields.map(f => f.key), ['delivery_site']);
    for (const supplier of suppliers) {
      const input = example.suppliers.find(value => value.name === supplier.name);
      assert.deepEqual(JSON.parse(state.clients.find(c => c.id === supplier.id).fields), input.fields);
    }
    const search = '/search?type=client&q=Fitzroy';
    assert.deepEqual((await h.json(search, undefined, reviewer)).results.map(r => r.clientId), [fitzroy.id]);
    assert.deepEqual((await h.json(search, undefined, preparer)).results, []);
    const filter = '?field=delivery_site&value=Fitzroy';
    assert.deepEqual((await h.json('/clients/segment' + filter, undefined, reviewer)).map(c => c.id), [fitzroy.id]);

    const csvPath = '/api/blotter/clients/profiles.csv';
    const unconfirmed = await h.send(csvPath, undefined, reviewer);
    assert.equal(unconfirmed.status, 403);
    assert.equal((await unconfirmed.json()).mfa, 'step-up');
    assert.equal((await h.request(csvPath, undefined, preparer)).status, 403);
    assert.equal((await h.request(csvPath)).status, 401);
    const csv = await h.request(csvPath + filter, undefined, reviewer);
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get('content-type'), /^text\/csv/);
    const expectedCsv = `"client_id","client_name","field:delivery_site"\r\n"${fitzroy.id}","${fitzroy.name}","Fitzroy"\r\n`;
    assert.equal(await csv.text(), expectedCsv);
    const all = await (await h.request(csvPath, undefined, h.owner)).text();
    assert.ok(all.includes(`"${suppliers[1].name}","Carlton"`));
    assert.ok(all.includes(`"'=Old supplier",""`), 'Old clients get empty cells and formulas are neutralized');

    const template = await h.json('/templates', example.template, h.owner);
    const firstPeriod = new Date().toISOString().slice(0, 7) + '-01';
    const [year, month] = firstPeriod.split('-').map(Number);
    const expectedDue = new Date(Date.UTC(year, month, 3)).toISOString().slice(0, 10);
    const rule = { ...example.recurrence, clientId: fitzroy.id, templateId: template.id, firstPeriod, endPeriod: firstPeriod,
      preparerEmail: staff[0].email, reviewerEmail: staff[1].email };
    const preview = await h.json('/rules/preview', rule, h.owner);
    assert.deepEqual(preview.schedule.map(p => [p.createOn, p.dueDate]), [[firstPeriod, expectedDue]]);
    assert.equal((await h.json('/rules', undefined, h.owner)).rules.length, 0);
    assert.equal((await h.json('/state', undefined, h.owner)).jobs.length, 0);
    await h.json('/rules', rule, h.owner);
    assert.equal((await h.json('/rules/run', {}, h.owner)).created, 1);
    assert.equal((await h.json('/rules/run', {}, h.owner)).created, 0);
    const [job] = (await h.json('/state', undefined, h.owner)).jobs;
    assert.deepEqual([job.due_date, job.currency, job.preparer_email, job.reviewer_email], [expectedDue, 'AUD', staff[0].email, staff[1].email]);
    const reminderPath = `/jobs/${job.id}/reminders`;
    const reminder = await h.json(reminderPath + '/preview', { templateId: message.id }, preparer);
    assert.ok(reminder.subject.startsWith('Harbour & Vine supplier statement'));
    assert.match(reminder.body, /attach your statement/);
    const sent = await h.json(reminderPath, { templateId: message.id }, preparer);
    const portalPath = new URL(sent.portalUrl).pathname;
    const portal = await h.json(portalPath);
    assert.deepEqual(portal.branding, brand);
    assert.deepEqual(portal.requests.map(r => r.label), example.template.requests);

    await h.json('/access/people', { email: staff[1].email, clientIds: [fitzroy.id], readOnly: false }, h.owner);
    assert.deepEqual((await h.json('/search?type=client&q=Carlton', undefined, reviewer)).results, []);
    assert.deepEqual(await h.json('/clients/segment?field=delivery_site&value=Carlton', undefined, reviewer), []);
    assert.equal(await (await h.request(csvPath, undefined, reviewer)).text(), expectedCsv);
    assert.equal(await (await h.request(csvPath + '?field=delivery_site&value=Carlton', undefined, reviewer)).text(), expectedCsv.split('\r\n')[0] + '\r\n');

    const cleared = await h.json('/portal-branding', { displayName: '', welcomeMessage: '', accent: '' }, h.owner);
    assert.deepEqual(cleared, { displayName: null, welcomeMessage: null, logo: null, accent: null });
  } finally {
    await h.close();
  }
});
