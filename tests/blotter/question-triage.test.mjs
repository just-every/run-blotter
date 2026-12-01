import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { harness } from './harness.mjs';

const preparer = 'prep@example.test', reviewer = 'review@example.test', outsider = 'other@example.test';
const note = 'Check the prior-year support before replying.';

test('MAIL-003 portal question triage through the staff Inbox, job history and client portal', async () => {
  const h = await harness();
  let browser, restored;
  try {
    const staff = {};
    for (const [email, role] of [[preparer, 'preparer'], [reviewer, 'reviewer'], [outsider, 'preparer']]) {
      await h.json('/team', { email, name: email, role }, h.owner);
      await h.json('/team/invite', { email }, h.owner);
      staff[email] = await h.login(email);
    }
    const client = await h.json('/clients', { name: 'Fennel Studio', contactName: 'Fern', contactEmail: 'fern@example.test' }, h.owner);
    const template = await h.json('/templates', { name: 'Monthly close', recurrence: 'monthly', steps: 'Review', requests: 'Statements', feeCents: 0 }, h.owner);
    const job = await h.json('/jobs', { clientId: client.id, templateId: template.id, periodStart: '2026-10-01', dueDate: '2026-11-01', dueNote: 'Agreed with the client',
      preparerEmail: preparer, reviewerEmail: reviewer }, h.owner);
    const jobPath = '/jobs/' + job.id, historyPath = '/clients/' + client.id + '/history?kind=messages';
    const link = await h.json(jobPath + '/reminders', {}, staff[preparer]);
    const portal = new URL(link.portalUrl, h.origin).pathname;
    const question = await h.json(portal + '/messages', { body: 'Can I use last year’s statements?' }, '');
    const other = await h.json(portal + '/messages', { body: 'Where do I upload receipts?' }, '');
    const triage = id => jobPath + '/portal/questions/' + id + '/triage';
    const queue = email => h.json('/inbox/questions', undefined, staff[email]);
    const ids = entries => entries.map(q => q.id).sort();
    assert.deepEqual(ids((await queue(preparer)).ready), [question.id, other.id].sort());
    assert.deepEqual((await queue(reviewer)).ready, []);
    assert.deepEqual((await queue(outsider)).ready, []);
    await h.json('/inbox/questions', undefined, '', 401);
    await h.json(jobPath, undefined, staff[outsider], 404);
    await h.json(historyPath, undefined, staff[outsider], 404);
    await h.json(triage(question.id), { action: 'done' }, staff[outsider], 404);
    await h.json(triage(question.id), { action: 'handoff', owner: outsider, note }, staff[preparer], 409);
    await h.json(triage(question.id), { action: 'handoff', owner: reviewer, note: '  ' }, staff[preparer], 400);
    browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM } : {}), args: ['--no-sandbox','--use-mock-keychain','--password-store=basic'] });
    const inbox = async (cookie, width) => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width, height: 900 } });
      await context.addCookies(cookie.split('; ').map(value => {
        const at = value.indexOf('=');
        return { name: value.slice(0, at), value: value.slice(at + 1), url: h.origin };
      }));
      const page = await context.newPage();
      await page.goto(h.origin + '/app');
      const region = page.getByRole('region', { name: /^My client questions/ });
      return { page, context, region, card: region.getByRole('article').filter({ hasText: 'Can I use last year’s statements?' }) };
    };
    const prep = await inbox(staff[preparer], 1100);
    await prep.card.getByRole('button', { name: 'Hand off', exact: true }).click();
    const options = prep.card.getByLabel('New owner');
    assert.equal(await options.locator(`option[value="${outsider}"]`).count(), 0);
    await options.selectOption(reviewer);
    await prep.card.getByLabel('Handoff note').fill(note);
    await prep.card.getByRole('button', { name: 'Send handoff' }).click();
    await prep.card.waitFor({ state: 'detached' });
    assert.deepEqual(ids((await queue(preparer)).ready), [other.id]);
    const reviewerQueue = await queue(reviewer);
    assert.deepEqual(reviewerQueue.ready.map(q => [q.id, q.handoff_note]), [[question.id, note]]);
    let history = await h.json(historyPath, undefined, staff[reviewer]);
    assert.equal(history.unresolved.find(q => q.id === question.id).owner, reviewer);
    assert.ok(history.history.some(e => e.action === 'portal.question_handoff' && e.actor === preparer && e.job_id === job.id && e.object_id === question.id));
    await h.json(triage(question.id), { action: 'done' }, staff[preparer], 403);
    await prep.context.close();

    // A scoped reviewer loses the question immediately when the client grant is withdrawn.
    const grant = (email, clientIds) => h.json('/access/people', { email, clientIds, readOnly: false }, h.owner);
    await grant(preparer, [client.id]);
    await grant(reviewer, []);
    assert.deepEqual((await queue(reviewer)).ready, []);
    await h.json(triage(question.id), { action: 'done' }, staff[reviewer], 404);
    await h.json(triage(other.id), { action: 'handoff', owner: reviewer, note }, staff[preparer], 409);
    await grant(reviewer, [client.id]);
    assert.deepEqual(ids((await queue(reviewer)).ready), [question.id]);
    const offboarding = { email: reviewer, workSuccessor: outsider, reviewSuccessor: 'owner@example.test' };
    const plan = await h.json('/team/offboard/preview', offboarding, h.owner);
    assert.match(plan.problems.join(), /cannot take client questions/);
    assert.deepEqual((await h.json('/team/offboard/preview', { ...offboarding, workSuccessor: preparer }, h.owner)).problems, []);

    const review = await inbox(staff[reviewer], 390);
    await review.card.getByText(note).waitFor();
    await review.card.getByRole('button', { name: 'Snooze', exact: true }).click();
    // Enter tomorrow in firm time and verify the UTC conversion even if the browser uses another zone.
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    await review.card.getByLabel('Snooze until').fill(tomorrow + 'T09:00');
    await review.card.getByRole('button', { name: 'Save snooze' }).click();
    await review.region.getByText('No client questions are ready.').waitFor();
    const snoozed = (await queue(reviewer)).snoozed[0];
    const firmTime = await h.json('/firm/time?at=' + encodeURIComponent(snoozed.snoozed_until), undefined, h.owner);
    assert.deepEqual([firmTime.localDate, firmTime.localTime], [tomorrow, '09:00']);
    history = await h.json(historyPath, undefined, staff[reviewer]);
    assert.equal(history.unresolved.find(q => q.id === question.id).due, 'snoozed until ' + snoozed.snoozed_until);
    const publicView = await h.json(portal, undefined, '');
    for (const hidden of [note, reviewer, 'snoozed_until', snoozed.snoozed_until]) assert.ok(!JSON.stringify(publicView).includes(hidden));

    const near = new Date(Date.now() + 8000).toISOString();
    await h.json(triage(question.id), { action: 'snooze', until: near }, staff[reviewer]);
    await review.page.reload();
    await review.region.getByText('No client questions are ready.').waitFor();
    const before = await queue(reviewer);
    assert.ok(before.at < near);
    assert.deepEqual(ids(before.snoozed), [question.id]);
    await review.card.getByRole('button', { name: 'Mark done' }).waitFor({ timeout: 20_000 });
    const after = await queue(reviewer);
    assert.ok(after.at >= near);
    assert.deepEqual(ids(after.ready), [question.id]);
    assert.deepEqual(after.snoozed, []);
    await review.card.getByRole('button', { name: 'Mark done' }).click();
    await review.card.waitFor({ state: 'detached' });
    assert.deepEqual((await queue(reviewer)).ready, []);
    assert.deepEqual(ids((await queue(preparer)).ready), [other.id]);
    await h.json(triage(question.id), { action: 'done' }, staff[reviewer], 409);
    const clientQuestion = (await h.json(portal, undefined, '')).messages.find(q => q.id === question.id);
    assert.deepEqual([clientQuestion.status, clientQuestion.closedAt], ['open', null]);
    assert.equal((await h.json('/state', undefined, staff[preparer])).jobs.find(j => j.id === job.id).client_questions, 2);
    history = await h.json(historyPath, undefined, staff[reviewer]);
    assert.equal(history.unresolved.find(q => q.id === question.id).owner, reviewer);
    assert.deepEqual(history.history.filter(e => e.action === 'portal.question_done').map(e => [e.actor, e.object_id]), [[reviewer, question.id]]);
    await review.context.close();

    // Keep both kinds of triage state in one archive, with exactly the exported portal fields.
    await h.json(triage(other.id), { action: 'snooze', until: snoozed.snoozed_until }, staff[preparer]);
    const archive = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const exported = archive.trim().split('\n').map(JSON.parse).filter(p => p.kind === 'part').flatMap(p => p.items)
      .filter(i => i.kind === 'row' && i.table === 'b_portal_items').map(i => i.row).sort((a, b) => a.id.localeCompare(b.id));
    const completed = exported.find(q => q.id === question.id);
    assert.equal(completed.owner_email, reviewer);
    assert.equal(completed.handoff_note, note);
    assert.ok(completed.triage_done_at);
    assert.equal(exported.find(q => q.id === other.id).snoozed_until, snoozed.snoozed_until);
    restored = await harness();
    await restored.json(triage(question.id), { action: 'done' }, restored.owner, 404);
    await restored.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    const roundTrip = await restored.json(jobPath, undefined, restored.owner);
    assert.deepEqual(roundTrip.portal.messages.sort((a, b) => a.id.localeCompare(b.id)), exported);

    // Completing internal triage still counts as unanswered. Only a portal reply frees a slot.
    for (let n = 0; n < 18; n++) await h.json(portal + '/messages', { body: `Additional question ${n + 1}` }, '');
    await h.json(portal + '/messages', { body: 'One too many' }, '', 429);
    const ownerDoor = '/clients/' + client.id + '/unresolved/owner';
    await h.json(ownerDoor, { kind: 'client_question', id: question.id, owner: preparer }, staff[reviewer]);
    const handedBack = (await queue(preparer)).ready.find(q => q.id === question.id);
    assert.equal(handedBack.handoff_note, note);
    await h.json(triage(question.id), { action: 'done' }, staff[preparer]);
    const reply = { body: 'Yes, please upload them on the Statements request.', replyTo: question.id };
    const answers = await Promise.all([staff[preparer], staff[reviewer]]
      .map(cookie => h.request('/api/blotter' + jobPath + '/portal/messages', reply, cookie)));
    assert.deepEqual(answers.map(r => r.status).sort(), [200, 409]);
    const replied = (await h.json(portal, undefined, '')).messages;
    assert.equal(replied.find(q => q.id === question.id).status, 'answered');
    assert.equal(replied.filter(q => q.replyTo === question.id).length, 1);
    const reassigned = await h.json(portal + '/messages', { body: 'A new question after the reply' }, '');
    assert.ok(!(await h.json(historyPath, undefined, staff[reviewer])).unresolved.some(q => q.id === question.id));

    await h.json(triage(other.id), { action: 'handoff', owner: reviewer, note }, staff[preparer]);
    await h.json(triage(other.id), { action: 'snooze', until: snoozed.snoozed_until }, staff[reviewer]);
    await h.json(triage(reassigned.id), { action: 'handoff', owner: reviewer, note }, staff[preparer]);
    await h.json(triage(reassigned.id), { action: 'done' }, staff[reviewer]);
    const successor = { ...offboarding, workSuccessor: preparer };
    const transfer = await h.json('/team/offboard/preview', successor, h.owner);
    assert.deepEqual(transfer.problems, []);
    assert.deepEqual(ids(transfer.portal), [other.id, reassigned.id].sort());
    await h.json('/team/offboard', { ...successor, fingerprint: transfer.fingerprint }, h.owner);
    await h.json('/inbox/questions', undefined, staff[reviewer], 401);
    const successorQueue = await queue(preparer);
    assert.deepEqual(successorQueue.snoozed.map(q => [q.id, q.snoozed_until, q.handoff_note]), [[other.id, snoozed.snoozed_until, note]]);
    assert.ok(!successorQueue.ready.some(q => q.id === reassigned.id));
    assert.equal((await h.json(historyPath, undefined, staff[preparer])).unresolved.find(q => q.id === reassigned.id).owner, preparer);

    // Sign-off and erasure use the existing practice doors. The archive before erasure is fenced by the newer journal.
    const detail = await h.json(jobPath, undefined, staff[preparer]);
    for (const request of detail.requests) {
      await h.json(`/requests/${request.id}/files`, { name: 'statements.pdf', mime: 'application/pdf', contentBase64: Buffer.from('%PDF').toString('base64') }, staff[preparer]);
      await h.json(`/requests/${request.id}/decide`, { decision: 'accept' }, staff[preparer]);
    }
    for (const step of detail.steps) await h.json(jobPath + '/steps', { ordinal: step.ordinal, done: true }, staff[preparer]);
    await h.json(jobPath + '/submit', {}, staff[preparer]);
    const reviewJob = await h.json(jobPath, undefined, h.owner);
    await h.json(jobPath + '/review', { revision: reviewJob.job.revision, decision: 'signoff', note: 'Checked the close' }, h.owner);
    const fresh = await h.json('/clients/' + client.id + '/detail', undefined, h.owner);
    await h.json('/clients/' + client.id + '/lifecycle', { revision: fresh.revision, lifecycle: 'archived' }, h.owner);
    const erasure = '/clients/' + client.id + '/erasure';
    const preview = await h.json(erasure + '/preview', undefined, h.owner);
    await h.json(erasure, { planHash: preview.planHash, confirm: 'Fennel Studio', reason: 'Client requested erasure' }, h.owner);
    const erased = await h.json(jobPath, undefined, h.owner);
    assert.equal(erased.portal.messages.find(q => q.id === question.id).handoff_note, null);
    const erasedSnooze = erased.portal.messages.find(q => q.id === other.id);
    assert.deepEqual([erasedSnooze.handoff_note, erasedSnooze.snoozed_until], [null, null]);
    const journal = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    await restored.close();
    restored = await harness();
    await restored.json('/restore', { archive, journal, confirm: 'RESTORE' }, restored.owner, 409);
  } finally {
    await browser?.close();
    await restored?.close();
    await h.close();
  }
});
