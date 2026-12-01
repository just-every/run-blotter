import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { harness } from './harness.mjs';

const fixture = fileURLToPath(new URL('../../fixtures/karbon-contacts.xlsx', import.meta.url));
const bytes = await readFile(fixture);
const body = { format: 'karbon-contacts', workbook: bytes.toString('base64'), filename: 'Karbon contact details.xlsx' };
const organization = 'Wattle & Co., "The Studio" Pty Ltd';
const nativeName = 'Huế Kitchen Pty Ltd';
const acknowledge = 'erasure history unverified: supply your latest erasure journal';

function reviseSheet(sheet, before, after) {
  const files = unzipSync(bytes);
  const path = `xl/worksheets/sheet${sheet}.xml`;
  const xml = strFromU8(files[path]);
  assert.ok(xml.includes(before));
  files[path] = strToU8(xml.replace(before, after));
  return { ...body, workbook: Buffer.from(zipSync(files)).toString('base64') };
}

test('MIGRATE-001 Karbon workbook: reviewed mapping, difficult rows, exact replay, owner and installation boundaries, portable journal and undo', async () => {
  const firm = await harness();
  let other;
  try {
    const state = () => firm.json('/state', undefined, firm.owner);
    const native = await firm.json('/clients', { name: nativeName }, firm.owner);
    const unrelated = await firm.json('/clients', { name: 'Unrelated Company', contacts: [{ name: 'Native contact', email: 'shared@books.example' }] }, firm.owner);
    const before = (await state()).clients;
    const possibleMatch = await firm.json('/import/preview', body, firm.owner);
    assert.match(possibleMatch.summary.errors.join(' '), /choose keep separate or match/);
    const possible = possibleMatch.clients.find(client => client.name === nativeName);
    assert.deepEqual(possible.candidates.map(client => client.id), [native.id]);

    const reviewed = { ...body, decisions: { [possible.sourceId]: { action: 'match', clientId: native.id } } };
    const preview = await firm.json('/import/preview', reviewed, firm.owner);
    assert.equal(preview.mappingVersion, 'karbon-contacts-v1');
    assert.deepEqual(preview.summary.errors, []);
    assert.equal(preview.summary.rows, 17);
    assert.equal(preview.summary.clients, 14);
    assert.match(preview.summary.warnings.join(' '), /Client Groups.*Client Members/);
    assert.ok(preview.summary.ignoredColumns.includes('People: Birth Date'));
    assert.equal(preview.clients.find(client => client.name === organization).contacts.length, 1);
    assert.equal(preview.clients.find(client => client.name === 'Zoë Périć').contacts.length, 2);
    assert.equal(preview.clients.find(client => client.name === 'Luca D’Angelo').contacts.length, 0);
    assert.ok(preview.clients.every(client => !client.candidates.some(candidate => candidate.id === unrelated.id)));
    assert.deepEqual((await state()).clients, before, 'Preview writes no clients');

    const invalid = await firm.json('/import/preview', reviseSheet(2, 'anh@personal.example', 'invalid email'), firm.owner);
    assert.match(invalid.summary.errors.join(' '), /People row 4: .*email/i);
    await firm.json('/import/commit', { ...reviseSheet(2, 'anh@personal.example', 'invalid email'), fingerprint: invalid.fingerprint }, firm.owner, 409);
    const conflicting = await firm.json('/import/preview', reviseSheet(2, '+61 412 555 018', '+61 412 555 019'), firm.owner);
    assert.match(conflicting.summary.errors.join(' '), /People row 9: Repeated contact identity has conflicting values/);
    const localPhone = await firm.json('/import/preview', reviseSheet(1, '+61 2 5550 0142', '(02) 5550 0142'), firm.owner);
    assert.match(localPhone.summary.errors.join(' '), /Organizations row 2: .*country code/);
    await firm.json('/import/preview', { ...body, workbook: Buffer.from('not a workbook').toString('base64') }, firm.owner, 400);
    await firm.json('/import/commit', { ...reviewed, ...reviseSheet(3, 'Wattle Group', 'Other Group'), fingerprint: preview.fingerprint }, firm.owner, 409);
    assert.deepEqual((await state()).clients, before);

    const commit = { ...reviewed, fingerprint: preview.fingerprint };
    const { job } = await firm.json('/import/commit', commit, firm.owner);
    assert.equal(job.state, 'completed');
    assert.equal((await firm.json('/import/commit', commit, firm.owner)).job.id, job.id);
    const clients = (await state()).clients;
    assert.equal(clients.length, before.length + 13);
    const contacts = name => firm.json(`/clients/${clients.find(client => client.name === name).id}/contacts`, undefined, firm.owner);
    const [wattle] = await contacts(organization);
    assert.equal(wattle.phone, '+61255500142');
    assert.equal(wattle.email, 'accounts@wattle.example');
    assert.equal(clients.find(client => client.name === organization).entity_type, 'business');
    assert.equal(clients.find(client => client.name === 'Anh Thị Nguyễn').entity_type, 'individual');
    const shared = await Promise.all(['Bayside Property Services', 'Northside Property Services', 'Léa Dubois'].map(contacts));
    assert.equal(new Set(shared.map(([contact]) => contact.id)).size, 3);
    for (const [contact] of shared) {
      assert.equal(contact.email, 'shared@books.example');
      assert.deepEqual([contact.authorized, contact.signer, contact.portal, contact.request_consent, contact.email_consent], [0, 0, 0, 0, 0]);
    }
    assert.deepEqual(await contacts(nativeName), [], 'Matching an existing client only records provenance');
    const journal = await firm.json('/import/status', { id: job.id }, firm.owner);
    assert.equal(journal.originals[0].sha256, createHash('sha256').update(bytes).digest('hex'));
    assert.equal(journal.originals[0].original.status, 'unavailable');

    await firm.json('/team', { email: 'reviewer@example.test', name: 'Reviewer', role: 'reviewer' }, firm.owner);
    await firm.json('/team/invite', { email: 'reviewer@example.test' }, firm.owner);
    const reviewer = await firm.login('reviewer@example.test');
    await firm.json('/import/preview', body, reviewer, 403);
    await firm.json('/import/commit', commit, reviewer, 403);
    await firm.json('/import/status', { id: job.id }, reviewer, 403);

    other = await harness({ bindings: { OWNER_EMAIL: 'other@example.test' } });
    await other.json('/import/status', { id: job.id }, firm.owner, 401);
    await other.json('/import/status', { id: job.id }, other.owner, 404);
    assert.deepEqual((await other.json('/state', undefined, other.owner)).clients, []);
    const archive = await (await firm.request('/api/blotter/backup', undefined, firm.owner)).text();
    await other.json('/restore', { archive, confirm: 'RESTORE', acknowledge }, other.owner);
    assert.equal((await other.json('/import/status', { id: job.id }, other.owner)).job.state, 'completed');
    await other.json('/import/undo', { id: job.id }, other.owner);
    assert.deepEqual((await other.json('/state', undefined, other.owner)).clients.map(client => client.id).sort(), before.map(client => client.id).sort());
    assert.equal((await state()).clients.length, clients.length, 'Undo in the restored installation does not affect the source');
  } finally {
    await other?.close();
    await firm.close();
  }
});

test('MIGRATE-001 Move in uploads the Karbon export and commits its reviewed workbook', async () => {
  const firm = await harness();
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: ['--use-mock-keychain', '--password-store=basic'] });
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    await context.addCookies(firm.owner.split('; ').map(cookie => {
      const divider = cookie.indexOf('=');
      return { name: cookie.slice(0, divider), value: cookie.slice(divider + 1), url: firm.origin };
    }));
    const page = await context.newPage();
    await page.goto(firm.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
    }
    await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Move in', exact: true }).click();
    await page.getByLabel('Import format').selectOption('karbon-contacts');
    await page.getByLabel('Karbon workbook').setInputFiles(fixture);
    await page.getByRole('button', { name: 'Preview (dry run)' }).click();
    await expect(page.getByText('17 rows · 14 entities')).toBeVisible();
    await expect(page.getByText(organization, { exact: true }).filter({ visible: true })).toBeVisible();
    await page.getByRole('button', { name: 'Import these clients' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Import committed.' })).toBeVisible();
    await page.getByRole('button', { name: 'View journal', exact: true }).click();
    await expect(page.getByText('Journal and undo report', { exact: true })).toBeVisible();
    assert.equal((await firm.json('/state', undefined, firm.owner)).clients.length, 14);
  } finally {
    await browser?.close();
    await firm.close();
  }
});
