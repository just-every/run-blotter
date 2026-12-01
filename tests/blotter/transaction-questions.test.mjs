import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chromium } from '@playwright/test';
import { harness } from './harness.mjs';

const preparerEmail = 'prep@example.test', reviewerEmail = 'reviewer@example.test';
const file = (name, mime, bytes) => ({ name, mime, contentBase64: Buffer.from(bytes).toString('base64') });
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const portalPath = result => new URL(result.portalUrl).pathname;
const statement = 'id,date,description,amount\n17,2026-09-09,Sensor,3640.00\n18,2026-09-09,Sensor,3640.00\n';
const originalReceipt = 'Receipt for statement line 17: sensor purchase.';
const followupReceipt = 'Itemized receipt for statement line 17, serial XT8.';
const prompt = 'What was the business purpose of this purchase? Attach its receipt.';
const followup = 'Please attach the itemized receipt showing the equipment serial number.';

test('LEDGER-002: statement-line questions retain client receipts and reviewer decisions and block sign-off until resolved', async () => {
  const h = await harness(), copies = [];
  let browser;
  try {
    for (const [email, role] of [[preparerEmail, 'preparer'], [reviewerEmail, 'reviewer'], ['partner@example.test', 'reviewer'], ['other@example.test', 'preparer']]) {
      await h.json('/team', { email, role, name: email }, h.owner);
      await h.json('/team/invite', { email }, h.owner);
    }
    const prep = await h.login(preparerEmail), reviewer = await h.login(reviewerEmail), other = await h.login('other@example.test');
    const client = await h.json('/clients', { name: 'Bright Smile Dental', contactName: 'Hannah Lee', contactEmail: 'hannah@example.test' }, h.owner);
    const foreign = await h.json('/clients', { name: 'Harbor Taco', contactName: 'Ari Cruz', contactEmail: 'ari@example.test' }, h.owner);
    const contact = (await h.json(`/clients/${client.id}/contacts`, undefined, h.owner))[0];
    const otherContact = await h.json(`/clients/${client.id}/contacts`, {
      name: 'Morgan Ellis', email: 'morgan@example.test', roles: ['bookkeeping'],
      authorized: true, portal: true, requestConsent: true, emailConsent: true, consentNote: 'Authorized to supply bookkeeping documents',
    }, h.owner);
    const template = await h.json('/templates', { name: 'Monthly close', recurrence: 'monthly', steps: 'Tie out statement', requests: 'Bank statement' }, h.owner);
    const type = await h.json('/work-types', { name: 'Close with partner sign-off', templateId: template.id, roles: ['partner'] }, h.owner);
    const job = clientId => h.json('/jobs', { clientId, templateId: template.id, workTypeId: type.id, periodStart: '2026-09-01', dueDate: '2026-10-15',
      dueNote: 'Recorded close date', preparerEmail, reviewerEmail, partnerEmail: 'partner@example.test' }, h.owner);
    const current = await job(client.id), outside = await job(foreign.id);
    const root = `/jobs/${current.id}`, path = `${root}/readiness/transactions`;
    const outsideRoot = `/jobs/${outside.id}`;
    const detail = await h.json(root, undefined, prep);
    const outsideDetail = await h.json(outsideRoot, undefined, prep);
    const request = detail.requests[0].id;
    const priorLink = portalPath(await h.json(`${root}/reminders`, { contactId: contact.id }, prep));
    const otherLink = portalPath(await h.json(`${root}/reminders`, { contactId: otherContact.id }, prep));
    const outsideLink = portalPath(await h.json(`${outsideRoot}/reminders`, {}, prep));
    const upload = await h.json(`/requests/${request}/files`, file('September.csv', 'text/csv', statement), prep);
    const outsideUpload = await h.json(`/requests/${outsideDetail.requests[0].id}/files`, file('Other.csv', 'text/csv', statement), prep);

    const transaction = { statementId: upload.id, lineRef: '17', postedOn: '2026-09-09', description: 'Sensor', amountCents: 364000, currency: 'USD', question: prompt };
    const read = (cookie = reviewer) => h.json(path, undefined, cookie);
    const decide = (q, body, cookie = reviewer, status = 200) => h.json(`${path}/${q}/decide`, body, cookie, status);
    await h.json(path, undefined, other, 404);
    await h.json(path, transaction, reviewer, 403);
    await h.json(path, { ...transaction, statementId: outsideUpload.id }, prep, 404);
    await h.json(path, { ...transaction, postedOn: '2026-99-99' }, prep, 400);

    browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM } : {}),
      args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
    const jobPanel = async cookie => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
      await context.addCookies(cookie.split('; ').map(entry => {
        const at = entry.indexOf('=');
        return { name: entry.slice(0, at), value: entry.slice(at + 1), url: h.origin };
      }));
      const page = await context.newPage();
      await page.goto(h.origin + '/app');
      await page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name: 'Jobs', exact: true }).click();
      await page.getByRole('row').filter({ hasText: client.name }).getByRole('button', { name: 'Open', exact: true }).click();
      return page.getByRole('region', { name: 'Transaction questions' });
    };
    const prepPanel = await jobPanel(prep);
    await prepPanel.getByText('Record a statement transaction', { exact: true }).click();
    await prepPanel.getByLabel('Statement file').selectOption(upload.id);
    await prepPanel.getByLabel('Statement line reference').fill(transaction.lineRef);
    await prepPanel.getByLabel('Transaction date').fill(transaction.postedOn);
    await prepPanel.getByLabel('Transaction description').fill(transaction.description);
    await prepPanel.getByLabel('Transaction amount').fill('3640.00');
    await prepPanel.getByLabel('Question to ask the client').fill(prompt);
    await prepPanel.getByRole('button', { name: 'Save question draft' }).click();
    const firstCard = prepPanel.getByRole('article').filter({ hasText: 'Line 17' });
    await firstCard.getByText(prompt, { exact: true }).waitFor();
    const q = (await read()).questions[0];
    const second = await h.json(path, { ...transaction, lineRef: '18' }, prep);
    await h.json(path, transaction, prep, 409);
    await decide(second.id, { decision: 'decline', note: 'Duplicate-looking purchase already documented' }, prep);
    assert.deepEqual((await h.json(priorLink, undefined)).transactionQuestions, []);
    await decide(q.id, { decision: 'approve', contactId: contact.id }, reviewer, 403);
    await firstCard.getByLabel('Client recipient').selectOption(contact.id);
    await firstCard.getByRole('button', { name: 'Approve for client portal' }).click();
    await firstCard.getByText('Share a new client link', { exact: true }).click();
    await decide(q.id, { decision: 'approve', contactId: contact.id }, prep, 409);
    await h.json(`${path}/${q.id}/link`, {}, reviewer, 403);
    await firstCard.getByRole('button', { name: 'Create client link' }).click();
    const firstLink = firstCard.getByLabel('Client portal link');
    await firstLink.waitFor();
    const freshLink = new URL(await firstLink.inputValue()).pathname;
    await h.json(priorLink, undefined, '', 404);
    const portal = await h.json(freshLink, undefined);
    assert.equal(portal.transactionQuestions.length, 1);
    const [asked] = portal.transactionQuestions;
    assert.deepEqual([asked.line_ref, asked.posted_on, asked.description, asked.amount_cents, asked.currency, asked.prompt],
      ['17', transaction.postedOn, transaction.description, transaction.amountCents, 'USD', prompt]);
    assert.equal(asked.statement_id, undefined, 'The portal only receives the approved line context');
    assert.deepEqual((await h.json(otherLink, undefined)).transactionQuestions, []);
    assert.deepEqual((await h.json(outsideLink, undefined)).transactionQuestions, []);
    const firstReply = { answer: 'A sensor for the imaging room.', receipt: file('receipt.txt', 'text/plain', originalReceipt) };
    const replyPath = (link, round) => `${link}/transaction-questions/${round}`;
    await h.json(replyPath(otherLink, asked.id), firstReply, '', 404);
    await h.json(replyPath(outsideLink, asked.id), firstReply, '', 404);
    await h.json(replyPath(freshLink, asked.id), { answer: firstReply.answer }, '', 400);
    await h.json(replyPath(freshLink, asked.id), { ...firstReply, receipt: { ...firstReply.receipt, contentBase64: 'a' } }, '', 400);
    await h.json(replyPath(freshLink, asked.id), firstReply, '', 403, { origin: 'https://other.example.test' });

    const restricted = await h.json(`/requests/${request}/files`, file('Restricted.csv', 'text/csv', 'id,date,description,amount\n19,2026-09-09,Printer,42.00\n'), prep);
    const restrictedQuestion = await h.json(path, { ...transaction, statementId: restricted.id, lineRef: '19', description: 'Printer', amountCents: 4200 }, prep);
    await decide(restrictedQuestion.id, { decision: 'approve', contactId: contact.id }, prep);
    const restrictedRound = (await h.json(freshLink, undefined)).transactionQuestions.find(row => row.line_ref === '19');
    assert.ok(restrictedRound, 'The approved question is visible before the source is restricted');
    for (const email of [preparerEmail, reviewerEmail, 'partner@example.test']) {
      await h.json('/access/people', { email, clientIds: [client.id], readOnly: false }, h.owner);
    }
    await h.json(`/access/documents/${restricted.id}`, { classification: 'Sensitive', reason: 'The statement has restricted information', emails: [reviewerEmail] }, h.owner);
    assert.deepEqual((await h.json(freshLink, undefined)).transactionQuestions.map(row => row.id), [asked.id]);
    await h.json(replyPath(freshLink, restrictedRound.id), firstReply, '', 404);
    assert.ok(!(await read(prep)).questions.some(row => row.id === restrictedQuestion.id));

    await h.json(`/requests/${request}/decide`, { decision: 'accept' }, prep);
    await h.json(`${root}/steps`, { ordinal: 1, done: true }, prep);
    await h.json(`${root}/submit`, {}, prep);
    const signoff = async (cookie, status) => {
      const { job } = await h.json(root, undefined, cookie);
      return h.json(`${root}/review`, { revision: job.revision, decision: 'signoff', note: 'Statement and itemized evidence reviewed' }, cookie, status);
    };
    const resolve = roundId => ({ decision: 'resolve', roundId, note: 'Itemized receipt confirms the purchase' });
    assert.match((await signoff(reviewer, 409)).error, /outstanding transaction questions/i);
    await decide(q.id, resolve(asked.id), reviewer, 409);
    const withdraw = { decision: 'withdraw', roundId: restrictedRound.id, note: 'The source statement was restricted before a response' };
    await decide(restrictedQuestion.id, withdraw, prep, 404);
    await decide(q.id, { ...withdraw, roundId: asked.id }, prep, 403);
    await decide(restrictedQuestion.id, withdraw, reviewer);
    assert.equal((await read()).questions.find(row => row.id === restrictedQuestion.id).declined_by, reviewerEmail);

    const browserContext = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 900 } });
    const page = await browserContext.newPage();
    page.setDefaultTimeout(45_000);
    const navigation = await page.goto(h.origin + freshLink);
    assert.equal(navigation.status(), 200);
    const panel = page.getByRole('region', { name: 'Transaction questions' });
    await panel.getByText(prompt, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await panel.getByLabel('Your answer').fill(firstReply.answer);
    await panel.getByLabel('Receipt', { exact: true }).setInputFiles({ name: 'receipt.txt', mimeType: 'text/plain', buffer: Buffer.from(originalReceipt) });
    await panel.getByRole('button', { name: 'Send answer and receipt' }).click();
    await page.getByRole('status').filter({ hasText: 'Answer and receipt sent for review.' }).waitFor();
    await h.json(replyPath(freshLink, asked.id), firstReply, '', 409);

    const receiptUrl = roundId => `/api/blotter${path}/receipts/${roundId}`;
    const download = await h.request(receiptUrl(asked.id), undefined, reviewer);
    assert.equal(download.status, 200);
    assert.equal(await download.text(), originalReceipt);
    assert.match(download.headers.get('content-disposition'), /^attachment;/);
    assert.equal((await h.request(receiptUrl(asked.id), undefined, other)).status, 404);
    assert.equal((await h.request(receiptUrl(asked.id).replace(current.id, outside.id), undefined, reviewer)).status, 404);
    assert.equal((await h.request(receiptUrl(asked.id))).status, 401);
    await decide(q.id, resolve(asked.id), prep, 403);
    await decide(q.id, resolve(asked.id), await h.login('partner@example.test'), 403);
    await signoff(reviewer, 409);

    await decide(q.id, { ...withdraw, roundId: asked.id }, reviewer, 409);
    const reviewPanel = await jobPanel(reviewer);
    await reviewPanel.getByRole('link', { name: 'Download receipt.txt' }).waitFor();
    await reviewPanel.getByText('Request more evidence', { exact: true }).click();
    await reviewPanel.getByLabel('What should the client send?').fill(followup);
    await reviewPanel.getByLabel('Client recipient').selectOption(otherContact.id);
    await reviewPanel.getByRole('button', { name: 'Send follow-up question' }).click();
    await reviewPanel.getByText('More evidence requested', { exact: true }).waitFor();
    await reviewPanel.getByText('Share a new client link', { exact: true }).click();
    await reviewPanel.getByRole('button', { name: 'Create client link' }).click();
    const followupLinkInput = reviewPanel.getByLabel('Client portal link');
    await followupLinkInput.waitFor();
    const followupLink = new URL(await followupLinkInput.inputValue()).pathname;
    await h.json(otherLink, undefined, '', 404);

    let question = (await read()).questions.find(item => item.id === q.id);
    assert.equal(question.statement_id, upload.id);
    assert.equal(question.statement_sha256, sha(statement));
    assert.equal(question.line_ref, '17');
    assert.equal(question.rounds[0].answer, firstReply.answer);
    assert.equal(question.rounds[0].receipt_sha256, sha(originalReceipt));
    assert.equal(question.rounds[0].decided_by, reviewerEmail);
    assert.equal(question.rounds[0].decision_note, followup);
    assert.equal(question.rounds[0].contact_id, contact.id);
    assert.equal(question.rounds[0].receipt_base64, undefined, 'The review map carries metadata only');
    const firstRounds = (await h.json(freshLink, undefined)).transactionQuestions;
    const nextRounds = (await h.json(followupLink, undefined)).transactionQuestions;
    assert.equal(firstRounds.length, 1, 'The first recipient never receives the new recipient’s round');
    assert.equal(nextRounds.length, 1, 'The new recipient never receives the earlier answer or receipt name');
    const [first] = firstRounds, [next] = nextRounds;
    assert.deepEqual([next.line_ref, next.ordinal, next.prompt], [first.line_ref, 2, followup]);
    assert.equal(next.answer, null);
    await signoff(reviewer, 409);

    const archived = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const restored = await harness(); copies.push(restored);
    await restored.json('/restore', { archive: archived, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    assert.deepEqual(await restored.json(path, undefined, restored.owner), await read(h.owner));
    const archiveRows = archive => archive.trim().split('\n').map(line => JSON.parse(line)).filter(part => part.kind === 'part')
      .flatMap(part => part.items).filter(row => ['b_transaction_questions', 'b_transaction_rounds'].includes(row.table));
    const records = archiveRows(archived);
    assert.equal(records.length, 6, 'Every transaction and round appears in the export');
    assert.deepEqual(archiveRows(await (await restored.request('/api/blotter/backup', undefined, restored.owner)).text()), records);
    assert.equal(await (await restored.request(receiptUrl(asked.id), undefined, restored.owner)).text(), originalReceipt);
    const restoredJob = (await restored.json(root, undefined, restored.owner)).job;
    await restored.json(`${root}/review`, { revision: restoredJob.revision, decision: 'signoff', note: 'Outstanding follow-up' }, restored.owner, 409);
    await restored.json(freshLink, undefined, '', 404);
    await restored.json(followupLink, undefined, '', 404);

    const payload = { answer: 'Here is the itemized receipt.', receipt: file('itemized.txt', 'text/plain', followupReceipt) };
    await h.json(replyPath(freshLink, next.id), payload, '', 404);
    const replies = await Promise.all([h.request('/api/blotter' + replyPath(followupLink, next.id), payload), h.request('/api/blotter' + replyPath(followupLink, next.id), payload)]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 409], 'Concurrent submissions store exactly one response');
    await h.json(`/clients/${client.id}/contacts`, { id: otherContact.id, revision: otherContact.revision, portal: false }, h.owner);
    await h.json(followupLink, undefined, '', 404);
    await signoff(reviewer, 409);
    await decide(q.id, resolve(asked.id), reviewer, 409);
    await decide(q.id, resolve(next.id));
    await signoff(reviewer, 200);
    assert.ok((await h.json(root, undefined, reviewer)).job.reviewed_at, 'The reviewer can advance to partner sign-off after resolution');
    const finished = await signoff(await h.login('partner@example.test'), 200);
    assert.equal(finished.job.status, 'signed_off');
    await h.json(freshLink, undefined, '', 404);
    question = (await read()).questions.find(item => item.id === q.id);
    assert.equal(question.status, 'resolved');
    assert.deepEqual(question.rounds.map(r => [r.id, r.receipt_sha256, r.decision, r.decided_by]),
      [[asked.id, sha(originalReceipt), 'more', reviewerEmail], [next.id, sha(followupReceipt), 'resolve', reviewerEmail]]);
    assert.equal(await (await h.request(receiptUrl(next.id), undefined, reviewer)).text(), followupReceipt);
    assert.equal(await (await h.request(`/api/blotter/files/${upload.id}`, undefined, prep)).text(), statement);

    const entity = await h.json(`/clients/${client.id}/detail`, undefined, h.owner);
    await h.json(`/clients/${client.id}/lifecycle`, { lifecycle: 'archived', revision: entity.revision }, h.owner);
    const plan = await h.json(`/clients/${client.id}/erasure/preview`, undefined, h.owner);
    assert.ok(plan.retained.some(item => item.key === 'transaction_evidence' && item.count === 1));
    await h.json(`/clients/${client.id}/erasure`, { planHash: plan.planHash, confirm: client.name, reason: 'Synthetic client closed' }, h.owner);
    assert.equal((await read(h.owner)).questions.find(item => item.id === second.id).draft, null);
    assert.equal((await read(h.owner)).questions.find(item => item.id === restrictedQuestion.id).rounds[0].prompt, null);
    assert.equal(await (await h.request(receiptUrl(next.id), undefined, h.owner)).text(), followupReceipt);
    const journal = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const stale = await harness(); copies.push(stale);
    await stale.json('/restore', { archive: archived, journal, confirm: 'RESTORE' }, stale.owner, 409);
  } finally {
    await browser?.close();
    await h.close();
    for (const copy of copies) await copy.close();
  }
});
