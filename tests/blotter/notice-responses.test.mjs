import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium, expect } from '@playwright/test';
import { unzipSync } from 'fflate';
import { b64, signedOff, team } from './erasure-fixture.mjs';
import { harness } from './harness.mjs';
import { pdfText } from './pdf-text.mjs';

const prepEmail = 'prep@example.test', reviewerEmail = 'reviewer@example.test';
const file = (name, content) => ({ name, mime: 'text/plain', contentBase64: b64(content) });
const setupAcknowledgment = 'erasure history unverified: supply your latest erasure journal';
const backup = async h => {
  const response = await h.request('/api/blotter/backup', undefined, h.owner);
  assert.equal(response.status, 200);
  return response.text();
};
const archiveRows = (archive, table, belongs) => archive.trim().split('\n').map(JSON.parse)
  .filter(record => record.kind === 'part').flatMap(part => part.items)
  .filter(item => item.kind === 'row' && item.table === table && belongs(item.row))
  .map(item => item.row).sort((a, b) => a.id.localeCompare(b.id));

async function browserReview(h, staff, noticeId, letter) {
  const browser = await chromium.launch({ headless: true,
    ...(process.env.BLOTTER_CHROMIUM_PATH ? { executablePath: process.env.BLOTTER_CHROMIUM_PATH } : {}),
    args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 1000 } });
    const page = await context.newPage();
    const signIn = async (cookie, path) => {
      await context.clearCookies();
      await context.addCookies(cookie.split('; ').map(part => {
        const at = part.indexOf('=');
        return { name: part.slice(0, at), value: part.slice(at + 1), url: h.origin };
      }));
      await page.goto(h.origin + path);
    };
    await signIn(h.owner, '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    const open = async cookie => {
      await signIn(cookie, `/app?notice=${noticeId}`);
      await expect(page.getByRole('heading', { name: 'Tax notices' })).toBeVisible();
      const notice = page.locator(`#notice-${noticeId}`);
      await notice.getByText('Response letter and packet', { exact: true }).click();
      return notice;
    };
    let notice = await open(staff.prep);
    await notice.getByRole('textbox', { name: 'Response letter' }).fill(letter);
    await notice.getByRole('checkbox', { name: 'transcript.txt' }).check();
    await notice.getByRole('button', { name: 'Save response draft' }).click();
    await expect(notice.getByText('Version 1 awaits approval.')).toBeVisible();
    notice = await open(staff.reviewer);
    await notice.getByText('Review draft and supporting evidence', { exact: true }).click();
    await expect(notice.getByText(letter.split('\n').at(-1), { exact: false })).toBeVisible();
    await expect(notice.getByRole('link', { name: 'transcript.txt' })).toHaveCount(2);
    await notice.getByRole('button', { name: 'Approve version 1' }).click();
    await expect(notice.getByText('Awaiting submission evidence.', { exact: false })).toBeVisible();
    notice = await open(staff.prep);
    const download = page.waitForEvent('download');
    await notice.getByRole('link', { name: 'Download manual e-file packet (ZIP)' }).click();
    const packet = await download;
    assert.equal(packet.suggestedFilename(), 'notice-response-v1.zip');
    await expect(notice.getByText('Awaiting submission evidence.', { exact: false })).toBeVisible();
    return await readFile(await packet.path());
  } finally { await browser.close(); }
}

test('NOTICE-002 / BASE-001: scoped browser review and download, immediate revocation, attributed archives and erasure fencing', async () => {
  const h = await harness();
  let restored;
  try {
    const staff = await team(h);
    const client = await h.json('/clients', { name: 'Eastside Workshop LLC' }, h.owner);
    const foreign = await h.json('/clients', { name: 'Unrelated Company LLC' }, h.owner);
    const template = await h.json('/templates', { name: 'Notice work', recurrence: 'monthly', steps: 'Review', requests: 'Source notice\nLedger' }, h.owner);
    const start = clientId => h.json('/jobs', { clientId, templateId: template.id, periodStart: '2026-01-01', dueDate: '2026-11-15',
      dueNote: 'Notice', preparerEmail: prepEmail, reviewerEmail }, h.owner);
    const job = await start(client.id), foreignJob = await start(foreign.id);
    const source = await signedOff(h, staff, job, file('source.txt', 'Notice from the agency'));
    const foreignRequest = (await h.json(`/jobs/${foreignJob.id}`, undefined, h.owner)).requests[0];
    const foreignFile = await h.json(`/requests/${foreignRequest.id}/files`, file('other.txt', 'Another company notice'), h.owner);
    const open = (cookie, fileId) => h.json('/notices', { fileId, agency: 'IRS', jurisdiction: 'federal', noticeType: 'CP2000', taxPeriod: '2025',
      noticeDate: '2026-10-01', responseDue: '2026-11-15', assigneeEmail: prepEmail }, cookie);
    const foreignNotice = (await open(h.owner, foreignFile.id)).notice.id;
    const foreignEvent = await h.json(`/notices/${foreignNotice}/events`, {
      kind: 'transcript', note: 'Other company evidence', file: file('foreign-transcript.txt', 'Foreign transcript original'),
    }, h.owner);
    const grant = (email, clientIds) => h.json('/access/people', { email, clientIds, readOnly: false }, h.owner);
    await grant(prepEmail, [client.id]);
    await grant(reviewerEmail, [client.id]);
    await h.json(`/notices/${foreignNotice}/responses`, undefined, staff.prep, 404);
    const { notice } = await open(staff.reviewer, source), path = `/notices/${notice.id}/responses`;
    assert.deepEqual((await h.json('/notices', undefined, staff.prep)).map(n => n.id), [notice.id]);
    assert.deepEqual((await h.json('/notices', undefined, staff.reviewer)).map(n => n.id), [notice.id]);

    const original = 'Transcript original for the approved response';
    const evidence = await h.json(`/notices/${notice.id}/events`, { kind: 'transcript', note: 'Approved response support', file: file('transcript.txt', original) }, staff.prep);
    const letter = 'Please find the transcript for this notice.\nThe ledger reconciles to the attached original.';
    await h.json(path, { letter, evidence: [foreignEvent.id], previousId: null }, staff.prep, 404);
    const browserPacket = unzipSync(await browserReview(h, staff, notice.id, letter));
    assert.equal(await pdfText(browserPacket['response-letter.pdf']), letter.replaceAll('\n', ''));
    assert.equal(Buffer.from(browserPacket['evidence/1-transcript.txt']).toString(), original);
    const { approved } = await h.json(path, undefined, staff.prep);
    const revision = await h.json(path, { letter: 'A revision citing the restricted transcript.', evidence: [evidence.id], previousId: approved.id }, staff.prep);
    const draft = revision.latest;

    const restrict = emails => h.json(`/access/documents/${encodeURIComponent('notice:' + evidence.id)}`, {
      classification: 'Tax evidence', reason: 'Restricted client transcript', emails,
    }, h.owner);
    await restrict([reviewerEmail]);
    const revoked = await h.json(path, undefined, staff.prep);
    assert.deepEqual([revoked.latest.canRead, revoked.latest.letter, revoked.latest.evidence, revoked.approved.canRead, revoked.approved.letter, revoked.evidenceOptions],
      [false, null, [], false, null, []]);
    assert.equal((await h.json(`/notices/${notice.id}`, undefined, staff.prep)).events[0].file_name, null);
    for (const kind of ['letter', 'packet']) await h.json(`${path}/${approved.id}/${kind}`, undefined, staff.prep, 409);
    await h.json(path, { letter, evidence: [evidence.id], previousId: draft.id }, staff.prep, 404);
    await restrict([prepEmail]);
    await h.json(`${path}/${draft.id}/approve`, {}, staff.reviewer, 409);
    await grant(reviewerEmail, []);
    assert.deepEqual(await h.json('/notices', undefined, staff.reviewer), []);
    await h.json(path, undefined, staff.reviewer, 404);
    await h.json(`${path}/${approved.id}/packet`, undefined, staff.reviewer, 404);

    const auditRows = (await h.json('/team', undefined, h.owner)).audit.filter(entry => entry.object_id === notice.id && entry.action.startsWith('notice.response_'));
    assert.deepEqual(auditRows.map(entry => [entry.actor, entry.action, entry.detail]).sort(), [
      [prepEmail, 'notice.response_drafted', approved.id], [reviewerEmail, 'notice.response_approved', approved.id],
      [prepEmail, 'notice.response_downloaded', `${approved.id}; packet`], [prepEmail, 'notice.response_drafted', draft.id],
    ].sort());
    const closePath = `/notices/${notice.id}/close`;
    await h.json(closePath, { outcome: 'exception', note: 'Handled by outside counsel' }, staff.prep);
    const before = await backup(h);
    restored = await harness();
    const report = await restored.json('/restore', { archive: before, confirm: 'RESTORE', acknowledge: setupAcknowledgment }, restored.owner);
    assert.equal(report.phase, 'complete');
    const after = await backup(restored);
    const responseRows = archive => archiveRows(archive, 'b_notice_responses', row => row.notice_id === notice.id);
    assert.equal(responseRows(before).length, 2);
    assert.deepEqual(responseRows(after), responseRows(before), 'Every response field survives backup and restore');
    assert.deepEqual(archiveRows(after, 'b_audit', row => auditRows.some(a => a.id === row.id)), auditRows.toSorted((a, b) => a.id.localeCompare(b.id)));
    const restoredResponse = await restored.request(`/api/blotter${path}/${approved.id}/packet`, undefined, restored.owner);
    assert.equal(restoredResponse.status, 200);
    assert.deepEqual(unzipSync(new Uint8Array(await restoredResponse.arrayBuffer())), browserPacket);

    const { revision: clientRevision } = await h.json(`/clients/${client.id}/detail`, undefined, h.owner);
    await h.json(`/clients/${client.id}/lifecycle`, { lifecycle: 'archived', revision: clientRevision }, h.owner);
    const preview = await h.json(`/clients/${client.id}/erasure/preview`, undefined, h.owner);
    assert.deepEqual(preview.blockers, []);
    assert.equal(preview.erase.find(step => step.table === 'b_notice_responses').count, 2);
    const removal = await h.json(`/clients/${client.id}/erasure`, { planHash: preview.planHash, confirm: client.name, reason: 'Approved retention erasure' }, h.owner);
    assert.ok(removal.retained.externalCopies.some(copy => copy.source === 'notice-response-downloads' && copy.holder.includes(prepEmail) && copy.count === 1));
    const erased = await backup(h);
    assert.deepEqual(responseRows(erased), []);
    assert.equal(archiveRows(erased, 'b_notice_events', row => row.id === evidence.id)[0].file_base64, null);
    assert.ok(!erased.includes(letter) && !erased.includes(b64(original)));
    await h.json(`${path}/${approved.id}/packet`, undefined, h.owner, 404);
    await restored.close();
    restored = await harness();
    const stale = await restored.json('/restore', { archive: before, journal: erased, confirm: 'RESTORE' }, restored.owner, 409);
    assert.match(stale.error, /erasure/);
  } finally {
    await restored?.close();
    await h.close();
  }
});
