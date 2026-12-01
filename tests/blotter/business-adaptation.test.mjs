import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { harness } from './harness.mjs';

const example = JSON.parse(await readFile(new URL('../../examples/harbour-and-vine/business.json', import.meta.url), 'utf8'));

test('PORTAL-002 / CRM-002 / SEARCH-001 / WORK-002: Harbour & Vine brands supplier communications, exports a delivery site segment and signs off recurring AUD work', async () => {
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
    assert.deepEqual(await h.json('/client/branding'), { logo: null, accent: null, displayName: null, welcomeMessage: null, name: null });
    await h.json('/portal-branding', example.portalBranding, reviewer, 403);
    const brand = await h.json('/portal-branding', example.portalBranding, h.owner);
    assert.deepEqual(await h.json('/client/branding'), { logo: null, ...example.portalBranding, accent: '#6d2948', name: null });
    assert.deepEqual(await h.json('/portal-branding', { removeLogo: true }, h.owner), brand, 'Logo edits preserve presentation');
    await h.json('/firm', { name: brand.displayName }, h.owner);
    const message = await h.json('/messages/templates', example.reminderTemplate, h.owner);

    await h.json('/clients', { name: '=Old supplier' }, h.owner);
    await h.json('/clients/fields', example.clientField, reviewer);
    await h.json('/clients', { name: 'Invalid site', fields: { delivery_site: 'Brunswick' } }, h.owner, 400);
    const suppliers = [];
    for (const input of example.suppliers) suppliers.push(await h.json('/clients', input, h.owner));
    const [fitzroy, carlton] = suppliers;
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
    const expectedCsv = `"client_id","client_name","field:delivery_site","blotter_profile_csv_v1"\r\n"${fitzroy.id}","${fitzroy.name}","Fitzroy","1"\r\n`;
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
    await checkStaffWorkspace(h, rule, fitzroy.name, expectedDue, expectedCsv);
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
    assert.deepEqual(portal.branding, { ...brand, name: brand.displayName });
    assert.deepEqual(portal.requests.map(r => r.label), example.template.requests);
    await checkPortalPages(h, portalPath);
    const [statement] = portal.requests;
    await h.json(`${portalPath}/requests/${statement.id}`, {
      name: 'supplier-statement.csv', mime: 'text/csv', contentBase64: Buffer.from('delivery,total\nFitzroy,25.00').toString('base64'),
    });
    await h.json(`/requests/${statement.id}/decide`, { decision: 'accept' }, preparer);
    const detail = await h.json(`/jobs/${job.id}`, undefined, preparer);
    for (const step of detail.steps) await h.json(`/jobs/${job.id}/steps`, { ordinal: step.ordinal, done: true }, preparer);
    const submitted = await h.json(`/jobs/${job.id}/submit`, {}, preparer);
    const approval = { revision: submitted.job.revision, decision: 'signoff', note: 'Statement agreed with delivery records' };
    await h.json(`/jobs/${job.id}/review`, approval, preparer, 403);
    const signedOff = await h.json(`/jobs/${job.id}/review`, approval, reviewer);
    assert.equal(signedOff.job.signed_off_by, staff[1].email);
    await h.json(portalPath, undefined, '', 404);

    const other = await h.json('/rules', { ...rule, clientId: carlton.id }, h.owner);
    await h.json('/access/people', { email: staff[1].email, clientIds: [fitzroy.id], readOnly: false }, h.owner);
    assert.deepEqual((await h.json('/search?type=client&q=Carlton', undefined, reviewer)).results, []);
    assert.deepEqual(await h.json('/clients/segment?field=delivery_site&value=Carlton', undefined, reviewer), []);
    assert.equal(await (await h.request(csvPath, undefined, reviewer)).text(), expectedCsv);
    assert.equal(await (await h.request(csvPath + '?field=delivery_site&value=Carlton', undefined, reviewer)).text(), expectedCsv.split('\r\n')[0] + '\r\n');
    const scoped = await h.json('/rules', undefined, reviewer);
    assert.deepEqual(scoped.rules.map(r => r.client_id), [fitzroy.id]);
    assert.deepEqual(scoped.held.map(p => p.job_id), [job.id]);
    assert.deepEqual(scoped.runs, []);
    await h.json(`/rules/${other.id}/activation`, undefined, reviewer, 404);
    await h.json('/rules/preview', { ...rule, clientId: carlton.id }, reviewer, 404);
    const futureStart = `${year + 3}-01-01`;
    const future = { ...rule, firstPeriod: futureStart, endPeriod: futureStart };
    assert.deepEqual((await h.json('/rules/preview', future, reviewer)).schedule.map(p => p.dueDate), [`${year + 3}-02-03`]);
    await h.json('/access/people', { email: staff[1].email, clientIds: [], readOnly: false }, h.owner);
    await h.json('/rules/preview', future, reviewer, 404);
    assert.equal(await (await h.request(csvPath, undefined, reviewer)).text(), expectedCsv.split('\r\n')[0] + '\r\n');
    const { audit } = await h.json('/team', undefined, h.owner);
    assert.ok(audit.some(event => event.actor === staff[1].email && event.action === 'clients.profiles_exported' && event.object_id === 'clients'));

    const cleared = await h.json('/portal-branding', { displayName: '', welcomeMessage: '', accent: '' }, h.owner);
    assert.deepEqual(cleared, { displayName: null, welcomeMessage: null, logo: null, accent: null, name: brand.displayName, uploadNote: '' });
  } finally {
    await h.close();
  }
});

async function checkStaffWorkspace(h, rule, clientName, expectedDue, expectedCsv) {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(h.owner.split('; ').map(cookie => {
      const separator = cookie.indexOf('=');
      return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: h.origin };
    }));
    const page = await context.newPage();
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Clients & templates' }).click();
    const segment = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Segments', exact: true }) });
    await segment.getByLabel('Field', { exact: true }).selectOption(example.clientField.key);
    await segment.getByLabel('Field value').fill('Fitzroy');
    await segment.getByRole('button', { name: 'Filter clients', exact: true }).click();
    await h.stepUp(h.owner);
    const downloading = page.waitForEvent('download');
    await segment.getByRole('link', { name: 'Download this segment CSV' }).click();
    assert.equal(await readFile(await (await downloading).path(), 'utf8'), expectedCsv);
    await page.getByText('Add a template', { exact: true }).click();
    await expect(page.getByLabel('Currency').locator('option[value="AUD"]')).toHaveText('AUD');
    await page.getByText('Add a template', { exact: true }).click();
    await page.getByText('Approve a rule', { exact: true }).click();
    const panel = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Recurring work', exact: true }) });
    const due = panel.getByLabel('Due, days after the period ends');
    const preview = panel.getByRole('button', { name: 'Preview rule', exact: true });
    const approve = panel.getByRole('button', { name: 'Approve rule', exact: true });
    await panel.getByLabel('Client', { exact: true }).selectOption({ label: clientName });
    await panel.getByLabel('Template', { exact: true }).selectOption(rule.templateId);
    await panel.getByLabel('First period starts').fill(rule.firstPeriod);
    await panel.getByLabel('Last period starts').fill(rule.endPeriod);
    await panel.getByLabel('Create months ahead').fill(String(rule.leadMonths));
    await panel.getByLabel('Where the due-date rule comes from').fill(rule.dueNote);
    await panel.getByLabel('Preparer', { exact: true }).selectOption(rule.preparerEmail);
    await panel.getByLabel('Reviewer', { exact: true }).selectOption(rule.reviewerEmail);
    await preview.click();
    await expect(approve).toBeVisible();
    await due.fill(String(rule.dueDays));
    await expect(approve).toHaveCount(0);
    await preview.click();
    const dueDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(expectedDue));
    await expect(panel.getByRole('listitem').filter({ hasText: '· create' })).toContainText(dueDay);
    await approve.click();
    await expect(page.getByRole('status').filter({ hasText: 'Rule approved' })).toBeVisible();
  } finally {
    await browser.close();
  }
}

async function checkPortalPages(h, portalPath) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 850 } });
    const long = { displayName: 'W'.repeat(80), welcomeMessage: 'W'.repeat(280) };
    for (const wording of [example.portalBranding, long]) {
      if (wording === long) await h.json('/portal-branding', long, h.owner);
      for (const [path, selector] of [['/client', '#portal-main'], [portalPath, 'header.topbar']]) {
        await page.goto(h.origin + path);
        await expect(page.getByText(wording.displayName, { exact: true })).toBeVisible();
        await expect(page.getByText(wording.welcomeMessage, { exact: true })).toBeVisible();
        await expect(page.locator(selector)).toHaveCSS('border-top-color', 'rgb(109, 41, 72)');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      }
    }
    await h.json('/portal-branding', example.portalBranding, h.owner);
  } finally {
    await browser.close();
  }
}

test('CRM-002 / IMPORT-001: client profiles preserve source IDs and typed values through Move in', async () => {
  const source = await harness();
  let destination;
  try {
    const defs = [example.clientField, { key: 'venue_note', label: 'Venue note', type: 'text' },
      { key: 'adjustment', label: 'Adjustment', type: 'number' }, { key: 'checked_on', label: 'Checked on', type: 'date' }];
    for (const def of defs) await source.json('/clients/fields', def, source.owner);
    const inputs = [
      { name: '=Yarra Table Wines', fields: { delivery_site: 'Fitzroy', venue_note: '=-"raw", note\nwith a second line', adjustment: '-12.5', checked_on: '2026-11-30' } },
      { name: "'Northbank Cellars", fields: { delivery_site: 'Carlton', venue_note: "'=literal apostrophe", adjustment: '0.000000001' } },
    ];
    const created = await Promise.all(inputs.map(input => source.json('/clients', input, source.owner)));
    const csv = await (await source.request('/api/blotter/clients/profiles.csv', undefined, source.owner)).text();
    assert.ok(csv.includes('"\'=Yarra Table Wines"') && csv.includes('"\'-12.5"') && csv.includes('"\'\'Northbank Cellars"'));
    destination = await harness();
    assert.deepEqual(await destination.json('/client/branding'), { logo: null, accent: null, displayName: null, welcomeMessage: null, name: null });
    const owner = destination.owner;
    let columns = await destination.json('/import/columns', { csv }, owner);
    const missing = await destination.json('/import/preview', { csv, mapping: columns.defaults }, owner);
    assert.deepEqual(missing.summary.ignoredColumns.sort(), defs.map(def => 'field:' + def.key).sort());
    assert.match(missing.summary.warnings.join(' '), /Columns kept in the original file only/);

    for (const def of defs) await destination.json('/clients/fields', def, owner);
    columns = await destination.json('/import/columns', { csv }, owner);
    const body = { csv, mapping: columns.defaults };
    const preview = await destination.json('/import/preview', body, owner);
    const legacy = await destination.json('/import/preview', { csv }, owner);
    const expected = inputs.map((input, index) => ({ ...input, sourceId: created[index].id }));
    expected[1].fields = { ...expected[1].fields, adjustment: '1e-9' };
    for (const result of [preview, legacy]) {
      assert.deepEqual(result.summary.errors, []);
      assert.deepEqual(result.summary.warnings, []);
      assert.deepEqual(result.clients.map(c => ({ name: c.name, fields: JSON.parse(c.fields), sourceId: c.sourceId })), [...expected].reverse());
    }
    await destination.json('/import/commit', { ...body, fingerprint: preview.fingerprint }, owner);
    const state = await destination.json('/state', undefined, owner);
    assert.deepEqual(state.clients.map(c => ({ name: c.name, fields: JSON.parse(c.fields) })), [...expected].reverse().map(({ name, fields }) => ({ name, fields })));
    const existing = state.clients.find(c => c.name === inputs[0].name);
    const detail = await destination.json(`/clients/${existing.id}/detail`, undefined, owner);
    await destination.json(`/clients/${existing.id}/profile`, { revision: detail.revision, fields: { delivery_site: 'Both venues' } }, owner);
    const matched = await destination.json('/import/preview', { ...body, decisions: { [created[0].id]: { action: 'match', clientId: existing.id } } }, owner);
    assert.ok(matched.summary.warnings.some(message => message.includes('keeps the existing fields') && message.includes('field:delivery_site')));
    const plain = await destination.json('/import/preview', { csv: "client_name\n'=ordinary CSV value\n", mapping: { client_name: 'client_name' } }, owner);
    assert.equal(plain.clients[0].name, "'=ordinary CSV value");
    const extended = 'client_id,client_name,blotter_profile_csv_v1,spare\nnew,\'=Example,1,extra\n';
    const withExtra = await destination.json('/import/preview', { csv: extended, mapping: { client_name: 'client_name', client_id: 'client_id' } }, owner);
    assert.equal(withExtra.clients[0].name, '=Example');
    assert.deepEqual(withExtra.summary.ignoredColumns, ['spare']);
  } finally {
    await destination?.close();
    await source.close();
  }
});
