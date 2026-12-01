import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { unzipSync } from 'fflate';
import { accountingPacket } from './document-packet-fixture.mjs';
import { enroll } from './erasure-fixture.mjs';
import { harness } from './harness.mjs';

const prepEmail = 'prep@example.test';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const route = job => `/jobs/${job.id}/deadline/tax-packet`;
const download = job => route(job) + '/download';
const approved = packet => ({ approved: true, preview: packet.preview });
const entries = bytes => unzipSync(new Uint8Array(bytes));
const manifestOf = contents => JSON.parse(Buffer.from(contents['manifest.json']).toString('utf8'));

async function browserPacket(h, job, sourceName) {
  const browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
  try {
    const { recovery } = await enroll(h, h.owner);
    const cookie = await h.login('owner@example.test');
    await h.json('/mfa/verify', { recoveryCode: recovery[0] }, cookie);
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } });
    await context.addCookies(cookie.split('; ').map(part => {
      const at = part.indexOf('=');
      return { name: part.slice(0, at), value: part.slice(at + 1), url: h.origin };
    }));
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(h.origin + '/app?job=' + job.id);
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
      await page.goto(h.origin + '/app?job=' + job.id);
    }
    const panel = page.getByRole('region', { name: 'Tax preparation packet', exact: true });
    const approval = panel.getByRole('button', { name: 'Approve and download ZIP' });
    const source = panel.getByRole('checkbox', { name: new RegExp(sourceName) });
    await source.check();
    assert.equal(await approval.count(), 0);
    await panel.getByRole('button', { name: 'Preview packet' }).click();
    await panel.getByText(/SHA-256 [a-f0-9]{64}/).waitFor();
    assert.match(await panel.innerText(), /Form 1040 · US · tax year 2025/);
    await source.uncheck();
    assert.equal(await approval.count(), 0);
    await source.check();
    await panel.getByRole('button', { name: 'Preview packet' }).click();
    const confirmSecondFactor = async () => {
      const prompt = await page.waitForEvent('dialog');
      assert.equal(prompt.type(), 'prompt');
      await prompt.accept(recovery[1]);
    };
    const [file] = await Promise.all([page.waitForEvent('download'), confirmSecondFactor(), approval.click()]);
    assert.match(file.suggestedFilename(), /^tax-preparation-2025-.*\.zip$/);
    return entries(await readFile(await file.path()));
  } finally { await browser.close(); }
}

test('INTEGRATE-002 manual tax packet downloads exactly the approved client-year PDFs and keeps filing status unchanged', async () => {
  const h = await harness();
  let restored;
  try {
    for (const email of [prepEmail, 'outside@example.test']) {
      await h.json('/team', { email, name: email, role: 'preparer' }, h.owner);
      await h.json('/team/invite', { email }, h.owner);
    }
    const prep = await h.login(prepEmail), outside = await h.login('outside@example.test');
    await h.json('/deadlines/rules/us-1040/approve', {}, h.owner);
    const client = await h.json('/clients', { name: 'Packet client', entityType: 'individual' }, h.owner);
    const otherClient = await h.json('/clients', { name: 'Other client', entityType: 'individual' }, h.owner);
    const template = await h.json('/templates', { name: 'Annual return', recurrence: 'annual', steps: 'Prepare return', requests: 'Tax originals\nPending evidence' }, h.owner);
    const obligation = entity => h.json(`/clients/${entity.id}/obligations`, { ruleKey: 'us-1040', state: 'CA' }, h.owner);
    const [o, otherO] = await Promise.all([obligation(client), obligation(otherClient)]);
    const start = (entity, obligationId, year) => h.json('/jobs', { clientId: entity.id, templateId: template.id, obligationId, periodStart: year + '-01-01', preparerEmail: prepEmail, reviewerEmail: 'owner@example.test' }, h.owner);
    const current = await start(client, o.id, 2025), prior = await start(client, o.id, 2024), other = await start(otherClient, otherO.id, 2025);
    await h.json('/access/people', { email: prepEmail, clientIds: [client.id, otherClient.id], readOnly: false }, h.owner);
    const jobDetail = job => h.json('/jobs/' + job.id, undefined, h.owner);
    const requestDoor = (request, action) => `/requests/${request.id}/${action}`;
    const original = accountingPacket(false, 1), corrected = accountingPacket(true, 1);
    const upload = (request, name, bytes = original, mime = 'application/pdf') => h.json(requestDoor(request, 'files'), { name, mime, contentBase64: bytes.toString('base64') }, prep);
    const accept = request => h.json(requestDoor(request, 'decide'), { decision: 'accept' }, prep);
    const [request, pending] = (await jobDetail(current)).requests;
    const first = await upload(request, 'statement.pdf');
    const second = await upload(request, 'statement.pdf');
    const excluded = await upload(request, 'unselected.pdf');
    const text = await upload(request, 'notes.txt', Buffer.from('Notes'), 'text/plain');
    const unaccepted = await upload(pending, 'pending.pdf');
    const otherRequest = (await jobDetail(other)).requests[0], priorRequest = (await jobDetail(prior)).requests[0];
    const foreign = await upload(otherRequest, 'foreign.pdf'), oldYear = await upload(priorRequest, 'prior.pdf');
    for (const entry of [request, otherRequest, priorRequest]) await accept(entry);
    const preview = (fileIds, actor = prep, status = 200) => h.json(route(current) + '/preview', { fileIds }, actor, status);
    assert.deepEqual(new Set((await h.json(route(current), undefined, prep)).sources.map(f => f.fileId)), new Set([first.id, second.id, excluded.id]));
    await h.json(route(current), undefined, outside, 404);
    await preview([first.id], '', 401);
    const key = await h.json('/keys', { label: 'Tax preparation assistant' }, h.owner);
    await h.json(route(current) + '/preview', { fileIds: [first.id] }, '', 401, { authorization: 'Bearer ' + key.key });
    for (const file of [foreign, oldYear, unaccepted, text]) await preview([first.id, file.id], prep, 404);
    await preview([first.id, first.id], prep, 400);

    const old = await preview([first.id]);
    await h.json(download(current), { preview: old.preview }, prep, 400);
    const stepUp = await h.json(download(current), approved(old), prep, 403);
    assert.equal(stepUp.mfa, 'step-up');
    await h.stepUp(prep);
    const reviewed = await preview([excluded.id]);
    const reviewDoor = `/document-packets/${excluded.id}/review`;
    const returned = await h.json(reviewDoor, { revision: null, status: 'returned', note: 'Confirm the dates on this statement' }, prep);
    const candidates = await h.json(route(current), undefined, prep);
    assert.ok(!candidates.sources.some(file => file.fileId === excluded.id), 'A returned PDF is ineligible even when its request is accepted');
    await preview([excluded.id], prep, 404);
    await h.json(download(current), approved(reviewed), prep, 409);
    await h.json(reviewDoor, { revision: returned.revision, status: 'accepted' }, prep);
    await h.json(download(current), approved(reviewed), prep, 409);

    const staging = await h.json(requestDoor(request, 'packet-uploads'), { name: 'statement.pdf', mime: 'application/pdf', size: corrected.length,
      sha256: sha256(corrected), pageCount: 1, source: 'Client', author: 'Practitioner', previousFileId: first.id }, prep);
    await h.json(`/packet-uploads/${staging.id}/chunks`, { chunkId: 'original', offset: 0, sha256: sha256(corrected), contentBase64: corrected.toString('base64') }, prep);
    const { fileId } = await h.json(`/packet-uploads/${staging.id}/complete`, {}, prep);
    await accept(request);
    await h.json(download(current), approved(old), prep, 409);
    await preview([first.id], prep, 404);
    const files = [fileId, second.id], selection = await preview(files);
    await h.json(download(prior), approved(selection), prep, 409);
    const otherLogin = await h.login(prepEmail);
    await h.json(download(current), approved(selection), otherLogin, 409);
    await h.json(`/access/documents/${second.id}`, { classification: 'Tax records', reason: 'Restricted originals', emails: [] }, h.owner);
    assert.equal((await h.json(route(current), undefined, prep)).sources.some(f => f.fileId === second.id), false);
    await h.json(download(current), approved(selection), prep, 409);
    await h.json(`/access/documents/${second.id}`, { classification: 'Tax records', reason: 'Practitioner approved', emails: [prepEmail] }, h.owner);
    const packet = await preview(files);
    const filing = () => h.json(`/jobs/${current.id}/filing-status`, undefined, h.owner);
    const before = await filing(), deadlineBefore = (await jobDetail(current)).deadline;
    assert.equal(before.source, null);
    const response = await h.request('/api/blotter' + download(current), approved(packet), prep);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/zip');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.match(response.headers.get('content-disposition'), /^attachment; filename="tax-preparation-2025-.*\.zip"$/);
    const zip = entries(await response.arrayBuffer()), manifest = manifestOf(zip);
    assert.deepEqual(manifest, packet.manifest);
    assert.deepEqual(manifest.return, { jobId: current.id, clientId: client.id, clientName: client.name, entityType: 'individual',
      form: '1040', jurisdiction: 'US', taxYear: 2025, periodStart: '2025-01-01', periodEnd: '2025-12-31' });
    assert.deepEqual(manifest.files.map(f => [f.fileId, f.packetId, f.version, f.sha256]), [
      [fileId, first.id, 2, sha256(corrected)], [second.id, second.id, 1, sha256(original)],
    ]);
    assert.deepEqual(Object.keys(zip).sort(), ['manifest.json', 'sources/01-statement.pdf', 'sources/02-statement.pdf']);
    assert.deepEqual(Buffer.from(zip[manifest.files[0].path]), corrected);
    assert.deepEqual(Buffer.from(zip[manifest.files[1].path]), original);
    const history = (await h.json(`/clients/${client.id}/history?kind=deadlines`, undefined, h.owner)).history.filter(event => event.action === 'deadline.tax_packet_downloaded');
    assert.equal(history.length, 1);
    assert.equal(history[0].actor, prepEmail);
    assert.deepEqual(JSON.parse(history[0].detail), { fileCount: 2, manifestSha256: sha256(zip['manifest.json']) });
    const browserZip = await browserPacket(h, current, 'unselected.pdf');
    assert.deepEqual(manifestOf(browserZip).files.map(f => f.fileId), [excluded.id]);
    assert.deepEqual(await filing(), before);
    assert.deepEqual((await jobDetail(current)).deadline, deadlineBefore);

    const archive = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    assert.ok(!archive.includes(packet.preview), 'The approval itself is session-bound and absent from archives');
    restored = await harness();
    await restored.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    await restored.json(download(current), approved(packet), restored.owner, 409);
    const restoredPreview = await restored.json(route(current) + '/preview', { fileIds: files }, restored.owner);
    const restoredZip = await restored.request('/api/blotter' + download(current), approved(restoredPreview), restored.owner);
    assert.equal(restoredZip.status, 200);
    assert.deepEqual(entries(await restoredZip.arrayBuffer()), zip);
    await h.json(`/files/${fileId}/erase`, { confirm: 'statement.pdf', reason: 'Client asked to erase the original' }, h.owner);
    await h.json(download(current), approved(packet), prep, 409);
    const erasure = await h.json(`/clients/${client.id}/erasure/preview`, undefined, h.owner);
    assert.ok(erasure.externalCopies.some(copy => copy.source === 'tax-packet-downloads' && copy.holder.includes(prepEmail) && copy.count === 1));
    const journal = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    await restored.close(); restored = await harness();
    await restored.json('/restore', { archive, journal, confirm: 'RESTORE' }, restored.owner, 409);
  } finally { await restored?.close(); await h.close(); }
});
