import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { harness } from './harness.mjs';
import { paymentFixture } from './payment-fixture.mjs';
import { billingSession, closeBillingWork } from './portal-billing-fixture.mjs';

const firmDay = (offset = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' })
  .format(new Date(Date.now() + offset * 86_400_000));
const acknowledge = 'erasure history unverified: supply your latest erasure journal';
const backup = async h => (await h.request('/api/blotter/backup', undefined, h.owner)).text();
const archiveRows = (archive, table) => archive.trim().split('\n').map(line => JSON.parse(line))
  .filter(record => record.kind === 'part').flatMap(part => part.items)
  .filter(item => item.kind === 'row' && item.table === table).map(item => item.row)
  .sort((a, b) => a.id.localeCompare(b.id));

async function browserPage(browser, h, cookie) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 850 } });
  await context.addCookies(cookie.split('; ').map(part => {
    const at = part.indexOf('=');
    return { name: part.slice(0, at), value: part.slice(at + 1), url: h.origin };
  }));
  return context.newPage();
}

test('PAY-002: a portal contact accepts a three-installment offer once, receipts reduce the balance, and missed installments reach the billing owner', async () => {
  const h = await harness();
  let browser, restored;
  try {
    const s = await paymentFixture(h, 90000);
    await closeBillingWork(h, s);
    const { id: invoiceId } = s.invoice, invoicePath = `/invoices/${invoiceId}`, staffPath = `${invoicePath}/installment-plans`;
    const portalPath = `/client/entities/${s.client.id}/billing`;
    const detail = () => h.json(invoicePath, undefined, h.owner);
    const customer = await billingSession(h, s);
    const other = await h.json(`/clients/${s.client.id}/contacts`, {
      name: 'Second billing contact', email: 'other-billing@example.test', roles: ['billing'],
      active: true, authorized: true, portal: true, requestConsent: true, emailConsent: true,
    }, h.owner);
    const otherContact = await billingSession(h, { client: s.client, billing: other });
    const foreign = await h.json('/clients', { name: 'Another entity' }, h.owner);
    const preparer = await h.login('preparer@example.test');
    const reviewerEmail = 'reviewer@example.test', reviewer = await h.login(reviewerEmail);
    const grantReviewer = clientIds => h.json('/access/people', { email: reviewerEmail, readOnly: false, clientIds }, h.owner);
    const steps = [2, 4, 9].map((offset, index) => ({ dueDate: firmDay(offset), amountCents: [20000, 30000, 40000][index] }));
    await h.json(staffPath, { installments: steps }, preparer, 403);
    await h.json(staffPath, { currency: 'AUD', installments: steps }, h.owner, 400);
    await h.json(staffPath, { installments: steps.toReversed() }, h.owner, 400);
    await h.json(staffPath, { installments: [{ ...steps[0], dueDate: '2027-99-99' }, ...steps.slice(1)] }, h.owner, 400);
    await h.json(staffPath, { installments: steps.slice(0, 2) }, h.owner, 409);

    browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM_PATH ? { executablePath: process.env.BLOTTER_CHROMIUM_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
    const staff = await browserPage(browser, h, h.owner);
    await staff.goto(`${h.origin}/app?invoice=${invoiceId}`);
    if (new URL(staff.url()).pathname === '/setup') {
      await staff.getByRole('checkbox').check();
      await staff.getByRole('button', { name: 'Finish setup' }).click();
      await staff.waitForURL('**/app');
      await staff.goto(`${h.origin}/app?invoice=${invoiceId}`);
    }
    const billing = staff.getByRole('region', { name: 'Installment plans' });
    await billing.getByText('Offer installment plan', { exact: true }).click();
    for (const [index, step] of steps.entries()) {
      await billing.getByLabel(`Installment ${index + 1} due date`).fill(step.dueDate);
      await billing.getByLabel(`Installment ${index + 1} in USD cents`).fill(String(step.amountCents));
    }
    await billing.getByRole('button', { name: 'Offer plan in portal' }).click();
    await expect(billing.getByText('Awaiting portal acceptance')).toBeVisible();
    const [offer] = (await detail()).installmentPlans;
    await grantReviewer([foreign.id]);
    await h.json(invoicePath, undefined, reviewer, 404);
    await grantReviewer([foreign.id, s.client.id]);
    assert.equal((await h.json(invoicePath, undefined, reviewer)).installmentPlans[0].id, offer.id);
    await grantReviewer([foreign.id]);
    await h.json(staffPath, { installments: steps }, h.owner, 409);
    const accept = `${portalPath}/installment-plans/${offer.id}/accept`;
    const receipt = `${staffPath}/${offer.id}/receipts`;
    await h.json(receipt, { amountCents: 20000, reference: 'unaccepted-receipt' }, h.owner, 409);
    await h.json(accept, {}, '', 401);
    await h.json(accept, {}, otherContact, 404);
    await h.json(accept.replace(s.client.id, foreign.id), {}, customer, 404);
    await h.json(accept, {}, customer, 403, { 'sec-fetch-site': 'cross-site' });
    assert.equal((await h.json(portalPath, undefined, otherContact)).installmentPlans, undefined);

    const template = await h.json('/messages/templates', { name: 'Bill reminder for plan test', scope: 'firm',
      subject: 'Ordinary installment-test invoice reminder', body: '{{invoice_amount}} due {{invoice_due_date}}.' }, h.owner);
    await h.json('/invoices/reminders', { offsets: [-30, -29, 0, 7], templateId: template.id, reason: 'Consent to invoice reminders' }, h.owner);
    const countReminders = () => h.mails.filter(mail => mail.subject === 'Ordinary installment-test invoice reminder').length;
    const invoiceDay = Date.parse(s.invoice.due_date + 'T17:00:00Z');
    await h.scheduled(new Date(invoiceDay - 30 * 86_400_000));
    assert.equal(countReminders(), 1, 'An offer alone does not pause ordinary reminders');

    const portal = await browserPage(browser, h, customer);
    await portal.goto(h.origin + '/client');
    const plans = portal.getByRole('region', { name: 'Installment plans' });
    await expect(plans.getByRole('list').last().getByRole('listitem')).toHaveCount(3);
    await plans.getByRole('button', { name: 'Accept installment plan' }).click();
    await expect(plans.getByText(/Installment plan accepted/)).toBeVisible();
    await h.json(accept, {}, customer, 409);
    const [accepted] = (await detail()).installmentPlans;
    assert.equal(accepted.status, 'accepted');
    assert.deepEqual(accepted.installments.map(i => [i.dueDate, i.amountCents]), steps.map(i => [i.dueDate, i.amountCents]));
    const audited = (await detail()).history.filter(a => a.action === 'invoice.installments_accepted');
    assert.equal(audited.length, 1);
    assert.equal(audited[0].actor, `client portal contact ${s.billing.id}`);

    await staff.reload();
    await billing.getByLabel('Received amount in USD cents').fill('25000');
    await billing.getByLabel('External receipt reference').fill('receipt-1');
    const [recorded] = await Promise.all([
      staff.waitForResponse(response => new URL(response.url()).pathname === '/api/blotter' + receipt),
      billing.getByRole('button', { name: 'Record receipt', exact: true }).click(),
    ]);
    assert.equal(recorded.status(), 200, await recorded.text());
    await expect(billing).toContainText(/650\.00 invoice balance/);
    await browser.close();
    browser = undefined;
    await h.json(receipt, { amountCents: 25000, reference: 'receipt-1' }, h.owner, 409);
    await h.json(receipt, { amountCents: 65001, reference: 'overpayment' }, h.owner, 409);
    await h.json(receipt, { currency: 'AUD', amountCents: 100, reference: 'non-usd' }, h.owner, 400);
    let statement = await h.json(portalPath, undefined, customer);
    assert.equal(statement.totals.openCents, 65000);
    assert.deepEqual(statement.installmentPlans[0].installments.map(i => i.remainingCents), [0, 25000, 40000]);
    assert.deepEqual(statement.payments, [], 'Manual receipts never create provider observations');

    await h.scheduled(new Date(invoiceDay - 29 * 86_400_000));
    assert.equal(countReminders(), 1, 'Acceptance pauses the next due invoice reminder');
    await h.scheduled(firmDay(4) + 'T17:00:00Z');
    const alerts = async (cookie = h.owner) => (await h.json('/notifications', undefined, cookie)).filter(n => n.invoice_id === invoiceId);
    assert.deepEqual((await alerts()).map(n => n.kind), ['payment_settled'], 'The second installment remains payable on its due day');
    assert.match((await alerts())[0].delivery, /in-app only/);
    await h.json('/notifications/settings', { timeZone: 'UTC', quietStart: '16:00', quietEnd: '18:00',
      digestTime: '07:00', leadDays: 1, emailKinds: ['payment_failed'] }, h.owner);
    const missedMail = () => h.mails.filter(mail => mail.subject === 'Blotter: Invoice installment missed');
    await h.scheduled(firmDay(5) + 'T17:00:00Z');
    assert.equal(missedMail().length, 0, 'Quiet hours defer the opted-in email');
    await h.restart();
    await h.scheduled(firmDay(5) + 'T19:00:00Z');
    await h.scheduled(firmDay(6) + 'T19:00:00Z');
    const missed = (await alerts()).filter(n => n.kind === 'payment_failed');
    assert.equal(missed.length, 1, 'Repeated runs and restarts flag the same missed installment only once');
    assert.equal(missed[0].to_email, s.invoice.owner_email);
    assert.equal(missed[0].summary, 'Invoice installment missed');
    assert.match(missed[0].delivery, /^accepted by/);
    assert.equal(missedMail().length, 1, 'The opted-in email sends once after quiet hours');
    assert.match(missedMail()[0].text, new RegExp(`invoice=${invoiceId}`));
    assert.deepEqual(await alerts(preparer), []);

    const saved = await backup(h);
    restored = await harness();
    await restored.json('/restore', { archive: saved, confirm: 'RESTORE', acknowledge }, restored.owner);
    const carried = await restored.json(invoicePath, undefined, restored.owner);
    assert.equal(carried.balance_cents, 65000);
    assert.equal(carried.installmentPlans[0].status, 'held');
    const reexport = await backup(restored);
    for (const table of ['b_invoice_installment_plans', 'b_invoice_credits', 'b_invoice_credit_uses', 'b_notifications']) {
      // Compare the plan's own notifications; unrelated staff notices can change independently.
      const installmentRows = archive => archiveRows(archive, table).filter(row => table !== 'b_notifications' || row.invoice_plan_id === offer.id);
      assert.ok(installmentRows(saved).length, `The archive includes ${table} evidence`);
      assert.deepEqual(installmentRows(reexport), installmentRows(saved), `${table} fields survive export and restore`);
    }
    await restored.json(receipt, { amountCents: 100, reference: 'restore-receipt' }, restored.owner, 409);
    await restored.scheduled(firmDay(10) + 'T17:00:00Z');
    assert.equal((await restored.json('/notifications', undefined, restored.owner)).filter(n => n.invoice_id === invoiceId && n.kind === 'payment_failed').length, 1);

    await grantReviewer([foreign.id, s.client.id]);
    await h.json(`/clients/${s.client.id}/unresolved/owner`, { kind: 'invoice', id: invoiceId, owner: reviewerEmail }, h.owner);
    await h.scheduled(firmDay(6) + 'T19:00:00Z');
    await h.scheduled(firmDay(7) + 'T19:00:00Z');
    assert.equal((await alerts(reviewer)).filter(n => n.kind === 'payment_failed').length, 1, 'An open missed installment follows the new billing owner once');
    assert.deepEqual(await alerts(), [], 'The former owner no longer sees the assigned notices');
    await h.json(receipt, { amountCents: 100, reference: 'reviewer-receipt' }, reviewer, 403);
    await grantReviewer([foreign.id]);
    assert.deepEqual(await alerts(reviewer), [], 'Revoked client scope hides installment notices immediately');

    await h.json(receipt, { amountCents: 65000, reference: 'receipt-2' }, h.owner);
    statement = await h.json(portalPath, undefined, customer);
    assert.equal(statement.totals.openCents, 0);
    assert.deepEqual(statement.installmentPlans[0].installments.map(i => i.remainingCents), [0, 0, 0]);
    await h.json(`/clients/${s.client.id}/contacts/${s.billing.id}/portal-revoke`, { reason: 'Contact revocation' }, h.owner);
    await h.json(accept, {}, customer, 404);
    await h.json(portalPath, undefined, customer, 404);

    const client = await h.json(`/clients/${s.client.id}/detail`, undefined, h.owner);
    await h.json(`/clients/${s.client.id}/lifecycle`, { revision: client.revision, lifecycle: 'archived' }, h.owner);
    const erasePath = `/clients/${s.client.id}/erasure`;
    const preview = await h.json(`${erasePath}/preview`, undefined, h.owner);
    assert.equal(preview.eligible, true, JSON.stringify(preview.blockers));
    assert.equal(preview.retained.find(row => row.key === 'billing_installment_plans').count, 1);
    const observed = preview.externalCopies.filter(copy => copy.source === 'invoice-installment-mail');
    assert.equal(observed.length, 2, 'Erasure accounts for the provider and staff mailbox copies');
    assert.ok(observed.every(copy => copy.count === 1));
    const erased = await h.json(erasePath, { planHash: preview.planHash, confirm: s.client.name, reason: 'Synthetic retention request' }, h.owner);
    assert.match(JSON.stringify(erased), /b_invoice_installment_plans/);
    assert.deepEqual((await detail()).installmentPlans, []);
    assert.deepEqual(await alerts(), []);
    const journal = await backup(h);
    await restored.close();
    restored = await harness();
    const stale = await restored.json('/restore', { archive: saved, journal, confirm: 'RESTORE', acknowledge }, restored.owner, 409);
    assert.match(stale.error, /predates|older|erasure/i);
  } finally {
    await browser?.close();
    await restored?.close();
    await h.close();
  }
});
