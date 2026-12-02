import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';

// READY-001: the approved question uses the existing client portal, at both widths.
export async function readinessPortalJourney(h, token) {
  const browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM } : {}), args: ['--no-sandbox','--use-mock-keychain','--password-store=basic'] });
  const evidence = process.env.BLOTTER_READINESS_EVIDENCE;
  if (evidence) await mkdir(evidence, { recursive: true });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    await page.goto(h.origin + '/portal/' + token);
    const todo = page.locator('section.panel').filter({ has: page.getByRole('heading', { name: 'Your to-dos', exact: true }) });
    await todo.getByText(/Please provide or clarify.*Bank statement.*Feb 2026/).waitFor();
    const capture = async phase => {
      for (const width of [1440,390]) {
        await page.setViewportSize({ width, height: 1000 });
        await todo.scrollIntoViewIfNeeded();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'Client question stays inside the viewport');
        if (evidence) await todo.screenshot({ path: `${evidence}/client-question-${phase}-${width}.png` });
      }
    };
    await capture('approved');
    await todo.getByLabel('Reply (optional)').fill('The February statement is attached; please review the new account.');
    await todo.getByRole('button', { name: 'Mark done', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'To-do completed' }).waitFor();
    assert.equal(await todo.getByRole('button', { name: 'Mark done', exact: true }).count(), 0);
    await capture('responded');
    await context.close();
  } finally { await browser.close(); }
}

export async function prepareBankReconciliationInBrowser(h, { jobId, prep, statementFileId, ledgerFileId }) {
  const browser = await chromium.launch({ headless: true, ...(process.env.BLOTTER_CHROMIUM ? { executablePath: process.env.BLOTTER_CHROMIUM } : {}), args: ['--no-sandbox','--use-mock-keychain','--password-store=basic'] });
  try {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
    const useSession = async cookie => {
      await context.clearCookies();
      await context.addCookies(cookie.split('; ').map(part => {
        const at = part.indexOf('=');
        return { name: part.slice(0, at), value: part.slice(at + 1), url: h.origin };
      }));
    };
    await useSession(h.owner);
    const page = await context.newPage();
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    await useSession(prep);
    await page.goto(h.origin + '/app?job=' + jobId);
    const workpaper = page.getByRole('region', { name: 'Bank reconciliation', exact: true });
    await workpaper.getByText('Prepare bank reconciliation', { exact: true }).click();
    await workpaper.getByLabel('Statement evidence', { exact: true }).selectOption(statementFileId);
    await workpaper.getByLabel('Ledger evidence', { exact: true }).selectOption(ledgerFileId);
    await workpaper.getByLabel('Statement ending balance', { exact: true }).fill('84210.55');
    await workpaper.getByLabel('Outstanding checks', { exact: true }).fill('2940');
    await workpaper.getByLabel('Deposits in transit', { exact: true }).fill('1215.30');
    await workpaper.getByLabel('Ledger ending balance', { exact: true }).fill('82485.80');
    await workpaper.getByRole('button', { name: 'Save bank reconciliation', exact: true }).click();
    await workpaper.getByText('The difference must be zero for sign-off.', { exact: true }).waitFor();
    assert.match(await workpaper.innerText(), /USD\s+0\.05/);
    assert.equal(await workpaper.getByRole('link', { name: 'Bank.txt', exact: true }).getAttribute('href'), `/api/blotter/files/${statementFileId}`);
    assert.equal(await workpaper.getByRole('link', { name: 'Ledger.txt', exact: true }).getAttribute('href'), `/api/blotter/files/${ledgerFileId}`);
    await page.setViewportSize({ width: 390, height: 1000 });
    await workpaper.getByText('Edit bank reconciliation', { exact: true }).click();
    assert.equal(await workpaper.evaluate(panel => panel.scrollWidth > panel.clientWidth), false, 'Bank reconciliation fits its mobile panel');
  } finally { await browser.close(); }
}
