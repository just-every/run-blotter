import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { harness } from './harness.mjs';
import { aiBindings, aiEdge, invoiceText } from './ai-fixture.mjs';

async function statementPdf(period) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  if (period) {
    page.drawText('Rivera Landscaping LLC · Fuel card statement', { x: 48, y: 760 });
    page.drawText(period, { x: 48, y: 730 });
    page.drawText('Printed on October 3, 2026', { x: 48, y: 700 });
  } else {
    const image = await pdf.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP1sAAAAASUVORK5CYII=');
    page.drawImage(image, { x: 48, y: 80, width: 500, height: 650 });
  }
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}

test('AI-002: Client documents flags the latest wrong-month statement, clears on replacement and asks staff to review a scan', async () => {
  const h = await harness({ bindings: aiBindings, aiResponse: aiEdge });
  try {
    const preparerEmail = 'preparer@example.test';
    for (const email of [preparerEmail, 'unassigned@example.test']) {
      await h.json('/team', { email, name: email, role: 'preparer' }, h.owner);
      await h.json('/team/invite', { email }, h.owner);
    }
    const preparer = await h.login(preparerEmail);
    const unassigned = await h.login('unassigned@example.test');
    const client = await h.json('/clients', { name: 'Rivera Landscaping LLC', contactName: 'Hector Rivera', contactEmail: 'rivera@example.test' }, h.owner);
    const template = await h.json('/templates', { name: 'Monthly close', recurrence: 'monthly', steps: 'Reconcile fuel purchases', requests: 'Fuel card statements\nInvoices' }, h.owner);
    const { id: job } = await h.json('/jobs', {
      clientId: client.id, templateId: template.id, periodStart: '2026-09-01', dueDate: '2026-10-15',
      dueNote: 'Agreed close date', preparerEmail, reviewerEmail: 'owner@example.test',
    }, h.owner);
    const detail = () => h.json(`/jobs/${job}`, undefined, preparer);
    const [request, invoices] = (await detail()).requests;
    const current = async () => (await detail()).requests.find(r => r.id === request.id);
    const settings = await h.json('/ai/settings', undefined, h.owner);
    assert.equal(settings.enabled, false);

    const { portalUrl } = await h.json(`/jobs/${job}/reminders`, {}, preparer);
    const portal = new URL(portalUrl).pathname;
    const august = await statementPdf('Statement period: Aug 1–31, 2026');
    const upload = (name, bytes) => ({ name, mime: 'application/pdf', contentBase64: bytes.toString('base64') });
    const wrong = await h.json(`${portal}/requests/${request.id}`, upload('september-statement.pdf', august));
    const augustFlag = { kind: 'wrong_month', fileId: wrong.id, expected: 'September 2026', printed: 'August 2026' };
    assert.deepEqual((await current()).statementReview, augustFlag);
    assert.equal((await current()).status, 'received');
    assert.equal(JSON.stringify(await h.json(portal)).includes('statementReview'), false);
    await h.json(`/jobs/${job}`, undefined, unassigned, 404);
    const invoice = await h.json(`/requests/${invoices.id}/files`, {
      name: 'invoice.txt', mime: 'text/plain', contentBase64: Buffer.from(invoiceText).toString('base64'),
    }, preparer);
    assert.equal((await detail()).requests.find(r => r.id === invoices.id).statementReview, null);
    assert.equal(h.aiCalls.length, 0);

    const attestationRef = 'Fictitious privacy attestation for synthetic fixture';
    await h.json('/ai/settings', { enabled: true, attestationRef }, h.owner);
    const suggestion = await h.json(`/jobs/${job}/ai`, { purpose: 'document', sourceKind: 'document', sourceId: invoice.id, confirm: true }, preparer);
    const draft = await h.json(`/ai/requests/${suggestion.requestId}/draft`, { output: suggestion.output }, preparer);
    const routed = await h.json(`/ai/drafts/${draft.id}/decisions`, { field: 'routing', decision: 'accept', targetRequestId: request.id }, preparer);
    const copyId = routed.decisions.find(d => d.field === 'routing').result_id;
    assert.ok((await current()).files.some(file => file.id === copyId));
    assert.deepEqual((await current()).statementReview, augustFlag, 'Routing a copy does not replace the latest upload');
    await h.json('/ai/settings', { enabled: false, attestationRef }, h.owner);

    const accessPath = `/access/documents/${wrong.id}`;
    const restriction = { classification: 'Fuel card statement', reason: 'Test the document’s own access grant' };
    await h.json('/access/people', { email: preparerEmail, readOnly: false, clientIds: [client.id] }, h.owner);
    await h.json(accessPath, { ...restriction, emails: [] }, h.owner);
    await h.json(`/files/${wrong.id}`, undefined, preparer, 404);
    assert.equal((await current()).statementReview, null, 'Job access alone cannot expose the period of a restricted file');
    await h.json(accessPath, { ...restriction, emails: [preparerEmail] }, h.owner);
    assert.deepEqual((await current()).statementReview, augustFlag);

    const browser = await chromium.launch({ headless: true, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH, args: ['--no-sandbox'] });
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      await context.addCookies(h.owner.split('; ').map(cookie => {
        const at = cookie.indexOf('=');
        return { name: cookie.slice(0, at), value: cookie.slice(at + 1), url: h.origin };
      }));
      const page = await context.newPage();
      await page.goto(h.origin + `/app?job=${job}`);
      if (new URL(page.url()).pathname === '/setup') {
        await page.getByRole('checkbox').check();
        await page.getByRole('button', { name: 'Finish setup' }).click();
        await page.goto(h.origin + `/app?job=${job}`);
      }
      const panel = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Client documents', exact: true }) });
      const wrongMonth = panel.getByText(/Wrong month.*August 2026.*September 2026/);
      await expect(wrongMonth).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Accept', exact: true }).first()).toBeEnabled();
      const bankRequest = panel.locator('article').filter({ hasText: 'Fuel card statements' });
      await bankRequest.getByText('Ask again', { exact: true }).click();
      await bankRequest.getByLabel('What should the client send instead?').fill('Please send the September statement.');
      await bankRequest.getByRole('button', { name: 'Ask the client again' }).click();
      await expect(bankRequest.getByText('Please send the September statement.', { exact: true })).toBeVisible();

      const september = await statementPdf('Statement period: 09/01/2026 - 09/30/2026');
      const fileInput = bankRequest.getByLabel('Add a file received another way');
      await fileInput.setInputFiles({ name: 'replacement.pdf', mimeType: 'application/pdf', buffer: september });
      await expect(bankRequest.getByRole('link', { name: 'replacement.pdf' })).toBeVisible();
      await expect(wrongMonth).toHaveCount(0);
      assert.equal((await current()).statementReview, null);
      const original = await h.request(`/api/blotter/files/${wrong.id}`, undefined, preparer);
      assert.equal(original.status, 200);
      assert.deepEqual(Buffer.from(await original.arrayBuffer()), august);

      for (const [name, printed] of [
        ['split-period.pdf', 'Statement period: August 15, 2026 through September 15, 2026'],
        ['multi-month.pdf', 'Statement period: September 2026 through October 2026'],
        ['year-missing.pdf', 'Statement period: September 1–30'],
      ]) {
        await fileInput.setInputFiles({ name, mimeType: 'application/pdf', buffer: await statementPdf(printed) });
        const file = bankRequest.locator('.file').filter({ has: page.getByRole('link', { name, exact: true }) });
        await expect(file.getByText(/Manual review needed.*September 2026/)).toBeVisible();
        assert.equal((await current()).statementReview.kind, 'manual_review');
      }

      await fileInput.setInputFiles({ name: 'scan.pdf', mimeType: 'application/pdf', buffer: await statementPdf() });
      const scan = bankRequest.locator('.file').filter({ has: page.getByRole('link', { name: 'scan.pdf', exact: true }) });
      await expect(scan.getByText(/Manual review needed.*September 2026/)).toBeVisible();
      await expect(wrongMonth).toHaveCount(0);
      const reviewed = await current();
      assert.deepEqual(reviewed.statementReview, { kind: 'manual_review', fileId: reviewed.files.at(-1).id, expected: 'September 2026' });
      assert.equal(reviewed.status, 'received');
      await bankRequest.getByRole('button', { name: 'Accept', exact: true }).click();
      await expect(bankRequest.getByText('Accepted', { exact: true })).toBeVisible();
      assert.equal((await current()).status, 'accepted');
      assert.equal(h.aiCalls.length, 1, 'Only the explicitly requested AI proposal contacted the provider');
    } finally {
      await browser.close();
    }
  } finally {
    await h.close();
  }
});
