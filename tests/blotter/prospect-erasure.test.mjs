import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { harness } from './harness.mjs';

test('ERASURE-002 / BASE-001: the principal erases one lost prospect after release of holds, with an attributed receipt and stale-restore refusal', async () => {
  const h = await harness();
  let target, browser;
  try {
    const pipeline = async (site = h) => (await site.json('/pipeline', undefined, site.owner)).prospects;
    const form = async label => {
      const html = await (await h.request('/intake')).text();
      const fields = new FormData();
      for (const [name, value] of Object.entries({
        token: html.match(/name="token" value="([^"]+)"/)[1], name: label + ' Business',
        contactName: label + ' Contact', contactEmail: label.toLowerCase() + '@intake.example',
        details: label + ' private answer', services: label + ' private service', source: label + ' referral',
        consent: 'yes', marketing: 'yes',
      })) fields.set(name, value);
      fields.append('uploads', new File([label + ' private upload'], label + '-private.txt', { type: 'text/plain' }));
      return fields;
    };
    const forms = await Promise.all(['Discard', 'Keep'].map(form));
    await h.json('/team', { email: 'reviewer@example.test', name: 'Riley', role: 'reviewer' }, h.owner);
    await h.json('/team/invite', { email: 'reviewer@example.test' }, h.owner);
    const reviewer = await h.login('reviewer@example.test');
    await new Promise(resolve => setTimeout(resolve, 3100));
    for (const fields of forms) assert.equal((await h.request('/intake', fields)).status, 200);

    const prospects = await pipeline();
    const lost = prospects.find(p => p.name === 'Discard Business');
    const other = prospects.find(p => p.name === 'Keep Business');
    assert.equal(lost.answers.details, 'Discard private answer');
    assert.ok(lost.answers.marketing);
    const scenarioChoice = p => ({ prospectId: p.id, service: p.services[0], workTypeId: '', firstDueDate: '2032-04-12' });
    const survivor = scenarioChoice(other);
    const scenarioInput = {
      name: 'Intake assumptions', from: '2032-04-12', weeks: 2,
      changes: { pipeline: [scenarioChoice(lost), survivor] },
    };
    const scenario = await h.json('/capacity/scenarios', scenarioInput, h.owner);
    const scenarioChoices = async (site = h) => (await site.json('/capacity/scenarios', undefined, site.owner))
      .find(s => s.id === scenario.id).changes.pipeline;
    assert.deepEqual(await scenarioChoices(), scenarioInput.changes.pipeline);
    const file = (p, site = h) => site.request(`/api/blotter/prospects/${p.id}/files/${p.files[0].id}`, undefined, site.owner);
    const path = `/prospects/${lost.id}`;
    const preview = (actor = h.owner, status = 200) => h.json(path + '/erasure/preview', undefined, actor, status);
    const approve = (plan, actor = h.owner, status = 200, options = {}) => h.json(path + '/erasure',
      { planHash: plan.planHash, confirm: lost.name, reason: 'Approved cleanup', ...options }, actor, status);
    const markLost = reason => h.json(path + '/stage', { stageId: 'ps-lost', reason }, h.owner);
    const holdData = { owner: 'reviewer@example.test', reviewDate: '2099-01-01', reason: 'Pending dispute' };
    assert.equal((await preview()).eligible, false);
    await h.json(path + '/retention', holdData, h.owner, 409);
    await markLost('Discard private loss reason');
    const initial = await preview();
    assert.equal(initial.eligible, true);
    assert.equal(initial.erase.find(step => step.table === 'b_prospect_files').count, 1);
    await preview(reviewer, 403);
    await approve(initial, reviewer, 403);
    await h.json(path + '/retention', holdData, reviewer, 403);
    assert.equal((await h.request('/api/blotter' + path + '/erasure/preview')).status, 401);
    await approve(initial, h.owner, 400, { confirm: 'Wrong business' });
    await approve(initial, h.owner, 400, { reason: '' });

    const client = await h.json('/clients', { name: 'Existing Customer' }, h.owner);
    const firmHold = await h.json(`/clients/${client.id}/retention`, { ...holdData, scope: 'class', kind: 'hold', class: 'prospect', firmWide: true }, h.owner);
    const held = await preview();
    assert.equal(held.eligible, false);
    assert.equal(held.holds[0].id, firmHold.id);
    await approve(initial, h.owner, 409);
    await h.json(`/retention/${firmHold.id}/release`, { reason: 'Firm-wide review complete' }, h.owner);

    const backup = async () => (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const exported = await h.json('/portability/exports', {}, h.owner);
    const exportPath = `/portability/exports/${exported.id}`;
    let exportStatus = await h.json(exportPath, undefined, h.owner);
    while (exportStatus.phase === 'building') {
      exportStatus = await h.json(exportPath + '/advance', { expectedPart: exportStatus.completed }, h.owner);
    }
    const oldDownload = await h.request('/api/blotter' + exportPath + '/download', undefined, h.owner);
    assert.equal(oldDownload.status, 200);
    const old = await oldDownload.text();
    assert.equal(await (await file(lost)).text(), 'Discard private upload');
    await approve(initial, h.owner, 409);
    const distributed = (await preview()).externalCopies;
    assert.deepEqual(distributed.map(({ source, holder, count }) => [source, holder, count]), [
      ['archive-downloads', 'owner@example.test', 1],
      ['file-downloads', 'owner@example.test', 1],
    ]);
    assert.match(old, /Discard private answer/);
    assert.match(old, /Discard-private\.txt/);

    browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM, args: ['--no-sandbox'] } : {}) });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 1000 } });
    await context.addCookies(h.owner.split('; ').map(cookie => {
      const at = cookie.indexOf('=');
      return { name: cookie.slice(0, at), value: cookie.slice(at + 1), url: h.origin };
    }));
    const page = await context.newPage();
    const openPipeline = async () => {
      await page.goto(h.origin + '/app');
      if (new URL(page.url()).pathname === '/setup') {
        await page.getByRole('checkbox').check();
        await page.getByRole('button', { name: 'Finish setup' }).click();
        await page.waitForURL('**/app');
      }
      await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Clients & templates', exact: true }).click();
    };
    await openPipeline();
    const row = page.locator('li').filter({ has: page.getByText(lost.name, { exact: true }) });
    await row.getByText('Erase lost prospect', { exact: true }).click();
    await row.getByRole('button', { name: 'Preview erasure', exact: true }).click();
    await row.getByText('Intake uploads downloaded by staff · owner@example.test · 1', { exact: true }).waitFor();
    await row.getByText('Place a legal hold', { exact: true }).click();
    await row.getByLabel('Hold owner (email)').fill(holdData.owner);
    await row.getByLabel('Review date').fill(holdData.reviewDate);
    await row.getByLabel('Hold reason').fill('Discard private hold evidence');
    await row.getByRole('button', { name: 'Place legal hold', exact: true }).click();
    await row.getByText(/Prospect hold · Discard private hold evidence · owner reviewer@example.test/).waitFor();
    const approveButton = row.getByRole('button', { name: 'Approve prospect erasure', exact: true });
    assert.equal(await approveButton.count(), 0);
    const targeted = await preview();
    assert.equal(targeted.eligible, false);
    assert.equal(targeted.holds[0].review_date, holdData.reviewDate);
    assert.equal((await h.json('/retention/holds', undefined, h.owner)).holds[0].client_name, lost.name);
    await approve(targeted, h.owner, 409);
    await h.json(`/files/${lost.files[0].id}/erase`, { confirm: lost.files[0].name, reason: 'Test hold scope' }, h.owner, 409);
    await h.json(path + '/stage', { stageId: 'ps-inquiry' }, h.owner, 409);
    assert.equal(await (await file(lost)).text(), 'Discard private upload');

    await row.locator('summary').filter({ hasText: /^Release hold$/ }).click();
    await row.getByLabel('Release reason').fill('Discard private release evidence');
    await row.getByRole('button', { name: 'Release hold', exact: true }).click();
    await approveButton.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await approve(initial, h.owner, 409);
    const allowed = await preview();
    await row.getByLabel(/Type the prospect name/).fill(lost.name);
    await row.getByLabel('Erasure reason (omit personal details)').fill('Approved cleanup');
    await approveButton.click();
    await page.getByRole('region', { name: 'Prospect erasure receipt' }).getByText(/Erased by owner@example.test/).waitFor();
    await page.getByText('Prospect erased', { exact: true }).waitFor();

    const after = await pipeline();
    const marker = after.find(p => p.id === lost.id);
    assert.equal(marker.name, 'Erased prospect');
    assert.deepEqual([marker.contact_name, marker.contact_email, marker.lost_reason], ['', '', null]);
    assert.deepEqual([marker.answers, marker.contacts, marker.files], [{}, [], []]);
    assert.deepEqual(after.find(p => p.id === other.id), other);
    assert.deepEqual(await scenarioChoices(), [survivor]);
    await h.json('/capacity/scenarios', scenarioInput, h.owner, 409);
    assert.equal(await (await file(other)).text(), 'Keep private upload');
    assert.equal((await file(lost)).status, 404);
    await h.json(exportPath + '/download', undefined, h.owner, 404);
    await h.json(path + '/stage', { stageId: 'ps-inquiry' }, h.owner, 409);
    await h.json(path + '/win', {}, h.owner, 409);
    await approve(allowed, h.owner, 409);

    const receipt = await h.json(`/erasures/${marker.erasure_receipt_id}`, undefined, h.owner);
    assert.equal(receipt.subjectId, lost.id);
    assert.equal(receipt.subjectKind, 'prospect');
    assert.equal(receipt.approvedBy, 'owner@example.test');
    assert.ok(receipt.approvedAt);
    assert.equal(receipt.reason, 'Approved cleanup');
    assert.deepEqual(receipt.steps, allowed.erase);
    assert.deepEqual(receipt.retained.externalCopies, allowed.externalCopies);
    await h.json(`/erasures/${receipt.id}`, undefined, reviewer, 403);
    await openPipeline();
    await page.getByRole('button', { name: 'View erasure receipt' }).click();
    await page.getByText(`Receipt ${receipt.id} · Approved cleanup`, { exact: true }).waitFor();

    const journal = await h.json('/erasure-journal', undefined, h.owner);
    assert.deepEqual(journal.receipts, [receipt]);
    assert.equal(journal.epoch, receipt.journalEpoch);
    assert.ok(journal.tombstones.length);
    const latest = await backup();
    for (const payload of ['Discard Business', 'Discard Contact', 'discard@intake.example', 'Discard referral', 'Discard private', 'Discard-private.txt', Buffer.from('Discard private upload').toString('base64')]) {
      assert.ok(!latest.includes(payload), `Archive excludes ${payload}`);
    }
    assert.match(latest, /Keep private answer/);
    assert.match(latest, /prospect\.erased/);

    target = await harness();
    await target.json(path + '/erasure/preview', undefined, target.owner, 404);
    const stale = await target.json('/restore', { archive: old, journal, confirm: 'RESTORE' }, target.owner, 409);
    assert.match(stale.error, /predates an erasure/);
    const [manifest, ...records] = old.trim().split('\n').map(line => JSON.parse(line));
    const closing = records.pop();
    const transfer = await target.json('/portability/imports', { manifest, confirm: 'RESTORE' }, target.owner);
    const importPath = `/portability/imports/${transfer.id}`;
    for (const part of records) await target.json(importPath + '/parts', { part }, target.owner);
    const staged = await target.json(importPath + '/finalize', {
      archiveHash: closing.archiveHash, contentHash: closing.contentHash, laterJournal: journal,
    }, target.owner, 409);
    assert.match(staged.error, /predates an erasure/);
    await target.json(importPath + '/abort', {}, target.owner);
    assert.deepEqual(await pipeline(target), []);
    const restored = await target.json('/restore', { archive: latest, journal: latest, confirm: 'RESTORE' }, target.owner);
    assert.equal(restored.phase, 'complete');
    const roundTrip = await pipeline(target);
    assert.deepEqual(roundTrip.find(p => p.id === lost.id), marker);
    assert.deepEqual(roundTrip.find(p => p.id === other.id), other);
    assert.deepEqual(await scenarioChoices(target), [survivor]);
    assert.equal((await file(lost, target)).status, 404);
    assert.equal(await (await file(other, target)).text(), 'Keep private upload');
    assert.deepEqual((await target.json('/erasure-journal', undefined, target.owner)).receipts, [receipt]);
  } finally {
    await browser?.close();
    await target?.close();
    await h.close();
  }
});
