import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { harness } from './harness.mjs';

test('MIGRATE-001 / BASE-001: principal previews and reconciles Karbon jobs, preserving native roles, provenance and replay across restore and erasure', async () => {
  const h = await harness();
  let restored;
  try {
    for (const [email, name, role] of [
      ['prep@example.test', 'Blair Preparer', 'preparer'],
      ['reviewer@example.test', 'Rory Reviewer', 'reviewer'],
    ]) {
      await h.json('/team', { email, name, role }, h.owner);
      await h.json('/team/invite', { email }, h.owner);
    }
    const preparer = await h.login('prep@example.test');
    const reviewer = await h.login('reviewer@example.test');
    const client = await h.json('/clients', { name: 'Élan Cedar LLC' }, h.owner);
    const template = await h.json('/templates', { name: 'Individual return', recurrence: 'annual', steps: 'Prepare', requests: 'Collect W-2', feeCents: 10000 }, h.owner);
    const type = await h.json('/work-types', { name: '1040', templateId: template.id, roles: ['partner'], budgetMinutes: 90 }, h.owner);
    const sub = await h.json('/sub-statuses', { name: 'On client documents', stage: 'waiting', workTypeIds: [type.id] }, h.owner);
    const rule = { name: 'Existing due rule', clientIds: [client.id], trigger: { kind: 'due', at: '2027-01-01T00:00:00Z' }, action: { kind: 'request', label: 'Automatic request' }, budget: 2 };
    const rulePreview = await h.json('/automation/preview', rule, h.owner);
    const saved = await h.json('/automation', { ...rule, fingerprint: rulePreview.fingerprint }, h.owner);
    await h.json(`/automation/${saved.id}/activate`, {}, h.owner);

    const csv = [
      'Work Item Key,Work Title,Client Name,Work Type,Status,Sub-status,Assignee Email,Assignee,Reviewer,Partner,Period Start,Start Date,Due Date,Planned Week',
      'karbon-test-work-A,"Tax, 2027",Élan CEDAR LLC,1040,Waiting,On client documents,,Blair Preparer,reviewer@example.test,owner@example.test,,1/1/2027,4/15/2028,2027-01-04',
      'karbon-test-work-B,Tax 2028,Élan Cedar LLC,1040,Needs specialist,,prep@example.test,Blair Preparer,reviewer@example.test,owner@example.test,2028-01-01,2028-01-02,2029-04-15,',
    ].join('\r\n');
    const input = { csv };
    const preview = () => h.json('/import/karbon-preview', input, h.owner);
    const commit = (fingerprint, cookie = h.owner, expected = 200) => h.json('/import/karbon-commit', { ...input, fingerprint }, cookie, expected);
    const state = () => h.json('/state', undefined, h.owner);
    const history = () => h.json(`/clients/${client.id}/history?kind=assignments`, undefined, h.owner);
    const before = await state(), historyBefore = await history(), mailBefore = h.mails.length;
    const reviewed = await preview();
    assert.deepEqual(reviewed.counts, { input: 2, ready: 1, imported: 0, alreadyImported: 0, held: 1 });
    assert.deepEqual(reviewed.ignoredColumns, ['Planned Week']);
    assert.deepEqual(reviewed.rows.map(row => row.discardedFields), [['Planned Week'], ['Assignee', 'Start Date']]);
    assert.equal(reviewed.rows[0].source.periodStart, '1/1/2027');
    assert.equal(reviewed.rows[0].source.dueDate, '4/15/2028');
    assert.deepEqual(reviewed.rows[0].mapping, {
      client: 'Élan Cedar LLC', workType: '1040', template: 'Individual return', stage: 'waiting', stageLabel: 'Waiting',
      subStatus: 'On client documents', preparer: 'prep@example.test', reviewer: 'reviewer@example.test', manager: null,
      partner: 'owner@example.test', periodStart: '2027-01-01', dueDate: '2028-04-15', budgetMinutes: 90,
    });
    assert.match(reviewed.rows[1].reasons.join(' '), /Unknown status.*Needs specialist/);
    assert.deepEqual((await state()).jobs, before.jobs);
    assert.deepEqual(await history(), historyBefore);
    assert.equal(h.mails.length, mailBefore);
    const repeating = csv.split('\r\n').map((line, index) => line + (index ? ',,Yes' : ',WorkScheduleKey,Repeating')).join('\r\n');
    const recurring = await h.json('/import/karbon-preview', { csv: repeating }, h.owner);
    assert.equal(recurring.counts.held, 2);
    assert.match(recurring.rows[0].reasons.join(' '), /Repeating work/);
    await h.json('/import/karbon-preview', input, reviewer, 403);
    await h.json('/import/karbon-preview', input, '', 401);
    await commit(reviewed.fingerprint, preparer, 403);
    await commit('stale', h.owner, 409);
    await h.json('/import/karbon-commit', { csv: csv.replace('Tax 2028', 'Changed after preview'), fingerprint: reviewed.fingerprint }, h.owner, 409);
    await h.json(`/sub-statuses/${sub.id}`, { name: 'Awaiting files', workTypeIds: [type.id] }, h.owner);
    await commit(reviewed.fingerprint, h.owner, 409);
    await h.json(`/sub-statuses/${sub.id}`, { name: 'On client documents', workTypeIds: [type.id] }, h.owner);
    assert.deepEqual((await state()).jobs, before.jobs);

    const commits = await Promise.all([commit(reviewed.fingerprint), commit(reviewed.fingerprint)]);
    const result = commits.find(entry => entry.counts.imported === 1);
    const replay = commits.find(entry => entry.counts.alreadyImported === 1);
    assert.deepEqual(result.counts, { input: 2, ready: 0, imported: 1, alreadyImported: 0, held: 1 });
    assert.deepEqual(replay.counts, { input: 2, ready: 0, imported: 0, alreadyImported: 1, held: 1 });
    assert.deepEqual(result.rows[1].reasons, reviewed.rows[1].reasons);
    assert.deepEqual(result.rows.map(row => row.discardedFields), reviewed.rows.map(row => row.discardedFields));
    const jobId = result.rows[0].jobId;
    assert.equal(replay.rows[0].jobId, jobId);
    assert.equal((await preview()).rows[0].jobId, jobId);
    assert.equal((await state()).jobs.length, before.jobs.length + 1);

    const detail = await h.json(`/jobs/${jobId}`, undefined, h.owner);
    assert.equal(detail.karbonSourceId, 'karbon-test-work-A');
    assert.equal((await h.json(`/jobs/${jobId}`, undefined, preparer)).karbonSourceId, undefined);
    assert.equal(detail.job.title, 'Tax, 2027');
    assert.equal(detail.job.work_type_id, type.id);
    assert.equal(detail.job.open_stage, 'waiting');
    assert.equal(detail.job.sub_status_id, sub.id);
    assert.equal(detail.job.partner_email, 'owner@example.test');
    assert.equal(detail.job.fee_cents, 0);
    assert.equal(detail.job.budget_minutes, 90);
    assert.deepEqual(detail.requests, []);
    assert.deepEqual(detail.statusHistory.map(event => [event.to_stage, event.to_sub_status_id, event.by]), [['waiting', sub.id, 'owner@example.test']]);
    assert.deepEqual((await history()).history.filter(e => e.action === 'job.karbon_imported').map(e => [e.object_id, e.actor]), [[jobId, 'owner@example.test']]);
    assert.equal(h.mails.length, mailBefore);
    await h.scheduled('2027-01-02T12:00:00Z');
    assert.equal((await h.json('/automation', undefined, h.owner)).attempts.some(a => a.job_id === jobId), false);

    const archived = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    restored = await harness();
    const anotherFirm = await restored.json('/import/karbon-preview', input, restored.owner);
    assert.deepEqual(anotherFirm.counts, { input: 2, ready: 0, imported: 0, alreadyImported: 0, held: 2 });
    assert.equal(anotherFirm.rows[0].jobId, null);
    await restored.json(`/jobs/${jobId}`, undefined, restored.owner, 404);
    await restored.json('/import/karbon-commit', { ...input, fingerprint: reviewed.fingerprint }, restored.owner, 409);
    await restored.json('/restore', { archive: archived, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    assert.equal((await restored.json(`/jobs/${jobId}`, undefined, restored.owner)).karbonSourceId, 'karbon-test-work-A');
    assert.equal((await restored.json('/import/karbon-commit', { ...input, fingerprint: reviewed.fingerprint }, restored.owner)).rows[0].jobId, jobId);

    await h.json(`/automation/${saved.id}/pause`, {}, h.owner);
    await h.json(`/automation/${saved.id}/activate`, {}, h.owner);
    await h.scheduled('2027-01-03T12:00:00Z');
    assert.equal((await h.json('/automation', undefined, h.owner)).attempts.some(a => a.job_id === jobId), false);
    const followUp = { ...rule, ruleId: saved.id, name: 'Reviewed post-import rule', action: { kind: 'status', stage: 'ready' } };
    const followUpPreview = await h.json('/automation/preview', followUp, h.owner);
    assert.deepEqual(followUpPreview.importedJobIds, [jobId]);
    const approved = await h.json('/automation', { ...followUp, fingerprint: followUpPreview.fingerprint }, h.owner);
    await h.json(`/automation/${approved.id}/activate`, {}, h.owner);
    await h.scheduled('2027-01-04T12:00:00Z');
    const moved = await h.json(`/jobs/${jobId}`, undefined, h.owner);
    assert.equal(moved.job.open_stage, 'ready');
    assert.deepEqual((await h.json('/automation', undefined, h.owner)).attempts.filter(a => a.job_id === jobId)
      .map(a => [a.rule_id, a.status]), [[approved.id, 'succeeded']]);
    const submitted = await h.json(`/jobs/${jobId}/submit`, { revision: moved.job.revision }, preparer);
    const reviewedJob = await h.json(`/jobs/${jobId}/review`, { revision: submitted.job.revision, decision: 'signoff', note: 'Review complete' }, reviewer);
    await h.json(`/jobs/${jobId}/review`, { revision: reviewedJob.job.revision, decision: 'signoff', note: 'Partner approved' }, h.owner);
    const clientDetail = await h.json(`/clients/${client.id}/detail`, undefined, h.owner);
    await h.json(`/clients/${client.id}/lifecycle`, { lifecycle: 'archived', revision: clientDetail.revision }, h.owner);
    const erasure = await h.json(`/clients/${client.id}/erasure/preview`, undefined, h.owner);
    assert.deepEqual(erasure.blockers, []);
    assert.ok(erasure.erase.some(step => step.table === 'b_karbon_work_sources' && step.count === 1));
    await h.json(`/clients/${client.id}/erasure`, { planHash: erasure.planHash, confirm: client.name, reason: 'Approved deletion' }, h.owner);
    const erased = await preview();
    assert.equal(erased.counts.held, 2);
    assert.match(erased.rows[0].reasons.join(' '), /earlier import.*erased/);
    assert.equal(erased.rows[0].jobId, null);
    const after = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    assert.ok(!after.includes('karbon-test-work-A'));
    const stale = await harness();
    try { await stale.json('/restore', { archive: archived, journal: after, confirm: 'RESTORE' }, stale.owner, 409); }
    finally { await stale.close(); }
  } finally {
    await restored?.close();
    await h.close();
  }
});

test('MIGRATE-001: Move in uploads, previews and reconciles a Karbon CSV at desktop and phone widths', async () => {
  const h = await harness();
  let browser;
  try {
    await h.json('/clients', { name: 'Birch LLC' }, h.owner);
    await h.json('/templates', { name: 'Monthly close', recurrence: 'monthly', steps: 'Reconcile', requests: 'Statement' }, h.owner);
    const csv = [
      'Work Item Key,Title,Client,Work Type,Status,Assignee,Start Date,Due Date,Planned Week',
      'karbon-ui-A,March close,Birch LLC,Monthly close,Ready to start,owner@example.test,2027-03-01,2027-04-15,2027-04-05',
      'karbon-ui-B,April close,Birch LLC,Monthly close,Unknown,owner@example.test,2027-04-01,2027-05-15,',
    ].join('\n');
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
    await context.addCookies(h.owner.split('; ').map(cookie => {
      const at = cookie.indexOf('=');
      return { name: cookie.slice(0, at), value: cookie.slice(at + 1), url: h.origin };
    }));
    const page = await context.newPage();
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
    }
    const moveIn = () => page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Move in', exact: true }).click();
    await moveIn();
    const panel = page.getByRole('region', { name: 'Karbon work import' });
    const file = panel.getByLabel('Karbon work CSV');
    const upload = (buffer = Buffer.from(csv)) => file.setInputFiles({ name: 'karbon-work.csv', mimeType: 'text/csv', buffer });
    const preview = panel.getByRole('button', { name: 'Preview Karbon work' });
    const counts = panel.getByRole('status');
    await upload();
    // Hold the request in transit so the assertion doesn't depend on response timing.
    const release = Promise.withResolvers();
    const previewUrl = '**/api/blotter/import/karbon-preview';
    await page.route(previewUrl, async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await Promise.all([page.waitForRequest(previewUrl), preview.click()]);
      await expect(file).toBeDisabled();
      await expect(preview).toBeDisabled();
    } finally { release.resolve(); }
    await expect(counts).toContainText('1 ready · 0 imported · 0 already imported · 1 held');
    await expect(panel.getByText('Fields omitted from this row: Planned Week')).toBeVisible();
    await expect(panel.getByText(/Unknown status for this work type/)).toBeVisible();
    assert.equal((await h.json('/state', undefined, h.owner)).jobs.length, 0);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Move in fits ${width}px`);
    }
    await panel.getByRole('button', { name: 'Import 1 mapped job' }).click();
    await expect(counts).toContainText('0 ready · 1 imported · 0 already imported · 1 held');
    await panel.getByRole('link', { name: 'Open job' }).click();
    await expect(page.getByText('Karbon work ID karbon-ui-A')).toBeVisible();
    await moveIn();
    await upload();
    await preview.click();
    await expect(counts).toContainText('0 ready · 0 imported · 1 already imported · 1 held');
    await upload(Buffer.from([0x80]));
    await expect(page.getByRole('alert')).toContainText('Save the Karbon work file as UTF-8 CSV');
    await expect(counts).toHaveCount(0);
    await expect(preview).toBeDisabled();
    assert.equal((await h.json('/state', undefined, h.owner)).jobs.length, 1);
  } finally {
    await browser?.close();
    await h.close();
  }
});
