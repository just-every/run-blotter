import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';
import { harness } from './harness.mjs';
import { enterpriseProvider } from './enterprise-provider.mjs';

const company = {
  name: 'Wattle Ledger Advisory',
  locale: 'en-AU',
  currency: 'AUD',
  timeZone: 'Australia/Sydney',
  email: 'practice@example.test',
  about: 'Bookkeeping and payroll for independent Australian businesses',
  offers: [{ name: 'Bookkeeping' }, { name: 'Payroll' }],
};
const privateContact = { phone: '+61 2 5550 0100', address: '1 Example Street, Sydney NSW', website: 'https://wattle.example.test' };
const run = promisify(execFile);
let fixture;

before(async () => {
  fixture = await mkdtemp(join(homedir(), '.blotter-company-test-'));
  await Promise.all(['src', 'public', 'package.json', 'wrangler.jsonc', 'vite.config.ts', 'tsconfig.json', 'deploy-site.json']
    .map(path => cp(path, join(fixture, path), { recursive: true })));
  await symlink(resolve('node_modules'), join(fixture, 'node_modules'), 'dir');
  const brandingPath = join(fixture, 'src/branding.json');
  const branding = JSON.parse(await readFile(brandingPath, 'utf8'));
  await writeFile(brandingPath, JSON.stringify({ ...branding, name: company.name, contact: { email: company.email, ...privateContact } }));
  await buildCompany();
});
after(async () => { if (fixture) await rm(fixture, { recursive: true, force: true }); });

async function buildCompany(starterTemplate) {
  const path = join(fixture, 'src/first-run.json');
  const manifest = JSON.parse(await readFile('src/first-run.json', 'utf8'));
  const content = { ...company, starterTemplate: starterTemplate ?? manifest.takes.starterTemplate.default };
  await writeFile(path, JSON.stringify({ ...manifest, content }));
  return run(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'build'], {
    cwd: fixture, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false' },
    maxBuffer: 4 * 1024 * 1024,
  });
}

test('Company setup opens the public portal and only same-origin owner navigation completes staff setup', async () => {
  const dist = join(fixture, 'dist'), assetDir = join(dist, 'client/assets');
  for (const asset of await readdir(assetDir)) {
    if (!asset.endsWith('.js')) continue;
    const source = await readFile(join(assetDir, asset), 'utf8');
    for (const [field, value] of Object.entries(privateContact)) {
      assert.ok(!source.includes(value), `Company contact ${field} must stay out of public assets`);
    }
  }
  const provider = enterpriseProvider();
  const h = await harness({ dist, bindings: provider.bindings, identityResponse: provider.response });
  try {
    const root = await h.send('/');
    assert.equal(root.headers.get('location'), '/client');
    assert.equal((await h.send('/client')).status, 200);
    const brand = await h.json('/client/branding');
    assert.deepEqual([brand.name, brand.welcomeMessage, brand.companyPortal], [company.name, company.about, { contactEmail: company.email }]);
    assert.equal((await h.send('/setup')).headers.get('location'), '/signin?returnTo=%2Fsetup');

    const staff = 'reviewer@example.test';
    await h.json('/team', { email: staff, name: 'Reviewer', role: 'reviewer' }, h.owner);
    await h.json('/team/invite', { email: staff }, h.owner);
    const reviewer = await h.login(staff);
    assert.equal((await h.send('/setup', undefined, reviewer)).headers.get('location'), '/app');
    const crossSite = await h.send('/setup', undefined, h.owner, { 'sec-fetch-site': 'cross-site' });
    const afterCrossSite = await h.db.prepare('SELECT 1 FROM oa_first_run').first();
    const head = await h.send('/setup', undefined, h.owner, { 'sec-fetch-site': 'same-origin' }, 'HEAD');
    assert.equal((await h.send('/setup', undefined, h.owner, { 'sec-fetch-site': 'same-origin' })).headers.get('location'), '/app');
    assert.equal((await h.send('/', undefined, h.owner)).headers.get('location'), '/app');
    assert.equal((await h.send('/app', undefined, h.owner)).status, 200);
    assert.equal((await h.json('/state', undefined, h.owner)).workspaceName, company.name);

    await h.json('/enterprise', { required: true, requireMfa: true, reason: 'Practice policy' }, h.owner);
    await h.json('/state', undefined, reviewer, 403);
    const stale = await h.send('/', undefined, reviewer);
    assert.deepEqual(
      { crossSite: crossSite.status, afterCrossSite, head: head.status, stale: stale.status, staleDestination: stale.headers.get('location') },
      { crossSite: 200, afterCrossSite: null, head: 200, stale: 303, staleDestination: '/client' },
    );
  } finally { await h.close(); }
});

test('Company starter runs an AUD job through review and export, and its archive restores practice records', async () => {
  const source = await harness({ dist: join(fixture, 'dist') });
  let destination;
  try {
    const state = await source.json('/state', undefined, source.owner);
    const { templates: [starter] } = state;
    const firm = await source.json('/firm/settings', undefined, source.owner);
    assert.deepEqual([firm.name, firm.locale, firm.currency, firm.timeZone, firm.services],
      [company.name, 'en-AU', 'AUD', 'Australia/Sydney', ['Bookkeeping', 'Payroll']]);
    assert.equal(state.templates.length, 1);
    assert.deepEqual([starter.currency, starter.fee_cents, JSON.parse(starter.steps).length, JSON.parse(starter.requests).length], ['AUD', 0, 3, 2]);
    const csv = await completeStarterJob(source, starter);

    await source.json('/portal-branding', { welcomeMessage: '' }, source.owner);
    await source.restart();
    assert.equal((await source.json('/client/branding')).welcomeMessage, null);
    assert.deepEqual((await source.json('/state', undefined, source.owner)).templates, state.templates);

    const backup = await source.request('/api/blotter/backup', undefined, source.owner);
    assert.equal(backup.status, 200, await backup.clone().text());
    const archive = await backup.text();
    destination = await harness();
    await destination.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, destination.owner);
    const restored = await destination.json('/state', undefined, destination.owner);
    assert.deepEqual(await destination.json('/firm/settings', undefined, destination.owner), firm);
    assert.deepEqual(restored.templates, state.templates);
    assert.equal((await destination.json('/client/branding')).welcomeMessage, null);
    assert.equal(await (await destination.request(csv.path, undefined, destination.owner)).text(), csv.contents);
    assert.equal(JSON.parse(archive.split('\n')[0]).tables.some(table => table.name === 'rer_first_run'), false);
  } finally { await destination?.close(); await source.close(); }
});

async function completeStarterJob(h, starter) {
  const prepEmail = 'preparer@example.test', ownerEmail = 'owner@example.test';
  await h.json('/team', { email: prepEmail, name: 'Preparer', role: 'preparer' }, h.owner);
  await h.json('/team/invite', { email: prepEmail }, h.owner);
  const prep = await h.login(prepEmail);
  const rate = await h.json('/team/rates', { email: prepEmail, rateCents: 15000, effectiveFrom: '2026-01-01' }, h.owner);
  assert.equal(rate.currency, 'AUD');
  const client = await h.json('/clients', { name: 'Banksia Bikes', contactName: 'Sam', contactEmail: 'sam@example.test' }, h.owner);
  const job = await h.json('/jobs', {
    clientId: client.id, templateId: starter.id, periodStart: '2026-10-01', dueDate: '2026-11-10',
    dueNote: 'Agreed with the client', preparerEmail: prepEmail, reviewerEmail: ownerEmail,
  }, h.owner);
  assert.deepEqual([job.currency, job.fee_cents], ['AUD', 0]);
  const jobPath = `/jobs/${job.id}`;
  const reminder = await h.json(jobPath + '/reminders', {}, prep);
  const portalPath = new URL(reminder.portalUrl).pathname;
  const { requests } = await h.json(portalPath);
  assert.deepEqual(requests.map(request => request.label), JSON.parse(starter.requests));
  for (const [index, request] of requests.entries()) {
    await h.json(`${portalPath}/requests/${request.id}`, {
      name: `source-${index}.txt`, mime: 'text/plain', contentBase64: Buffer.from('Sample source').toString('base64'),
    });
    await h.json(`/requests/${request.id}/decide`, { decision: 'accept' }, prep);
  }
  const { steps } = await h.json(jobPath, undefined, prep);
  assert.deepEqual(steps.map(step => step.label), JSON.parse(starter.steps));
  for (const step of steps) await h.json(jobPath + '/steps', { ordinal: step.ordinal, done: true }, prep);
  const submitted = await h.json(jobPath + '/submit', {}, prep);
  const approval = { revision: submitted.job.revision, decision: 'signoff', note: 'Source documents reviewed' };
  await h.json(jobPath + '/review', approval, prep, 403);
  await h.json(jobPath + '/review', approval, h.owner);
  await h.json(portalPath, undefined, '', 404);

  const time = await h.json(jobPath + '/time', { date: '2026-10-05', minutes: 30, description: 'Reconciled statements' }, prep);
  await h.json('/timesheets/submit', { weekStart: '2026-10-05' }, prep);
  await h.json(`/time/${time.id}/review`, { decision: 'approve' }, h.owner);
  const exportInputs = { title: 'October bookkeeping', sourceKeys: ['time:' + time.id] };
  const draft = await h.json('/exports', exportInputs, h.owner);
  assert.equal(draft.totalCents, 7500);
  const billing = await h.json('/billing', undefined, h.owner);
  const saved = billing.exports.find(row => row.id === draft.id);
  await h.json(`/exports/${draft.id}/approve`, { revision: saved.revision, reviewNote: 'Checked October billing' }, h.owner);
  await h.json('/exports', exportInputs, h.owner, 409);
  const path = `/api/blotter/exports/${draft.id}/csv`;
  const response = await h.request(path, undefined, h.owner);
  assert.equal(response.status, 200);
  const contents = await response.text();
  const [header, line, total] = contents.trimEnd().split('\r\n');
  assert.match(header, /,amount_cents,currency$/);
  assert.match(line, /,7500,AUD$/);
  assert.match(total, /,7500,AUD$/);
  return { path, contents };
}

test('Company setup refuses a starter checklist with malformed entries before building', async () => {
  await assert.rejects(buildCompany({
    name: 'Quarterly bookkeeping', recurrence: 'quarterly',
    steps: ['Reconcile accounts', { label: 'Review reconciliation' }], requests: ['Bank statements'],
  }), error => /starterTemplate\.steps/.test(error.stderr));
});
