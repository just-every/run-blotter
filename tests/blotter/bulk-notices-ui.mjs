import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';

const withCookie = (browser, h, cookie) => browser.newContext({
  ignoreHTTPSErrors: true, timezoneId: 'UTC', viewport: { width: 1440, height: 1000 },
}).then(async context => {
  await context.addCookies(cookie.split('; ').map(c => {
    const at = c.indexOf('=');
    return { name: c.slice(0, at), value: c.slice(at + 1), url: h.origin };
  }));
  return context;
});

export async function composePortalNotices(h, templateId, workTypeId, sendAt) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await withCookie(browser, h, h.owner)).newPage();
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    await page.getByRole('button', { name: 'Clients & templates', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Bulk portal notices' });
    await panel.getByLabel('Engagement message template').selectOption(templateId);
    await panel.getByLabel('Work type', { exact: true }).selectOption(workTypeId);
    await panel.getByLabel('Client tag').fill('portal-kickoff');
    await panel.getByLabel('Entity type').selectOption('individual');
    await panel.getByLabel('Engagement reason').fill('Month-end status for current clients');
    const preview = page.waitForResponse(res => res.url().endsWith('/bulk-messages/preview') && res.ok());
    await panel.getByRole('button', { name: 'Preview portal notices' }).click();
    const batch = await (await preview).json();
    await expect(panel.getByText('3 recipients · 1 excluded', { exact: true })).toBeVisible();
    await expect(panel.getByText('Monthly close for Alder Books', { exact: true })).toBeVisible();
    await expect(panel.getByText('no active, accepted portal grant', { exact: false })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await panel.getByLabel('Delivery time (your local time)').fill(sendAt.slice(0, 16));
    await panel.getByRole('button', { name: 'Schedule portal notices' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Portal notices scheduled' })).toBeVisible();
    return batch;
  } finally {
    await browser.close();
  }
}

export async function openPortalInbox(h, cookie, subject, body, foreignSubject) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await (await withCookie(browser, h, cookie)).newPage();
    await page.goto(h.origin + '/client');
    const inbox = page.getByRole('region', { name: 'Inbox', exact: true });
    await expect(inbox.getByText(subject, { exact: true })).toHaveCount(1);
    await expect(inbox.getByText(body, { exact: true })).toBeVisible();
    await expect(inbox.getByText(foreignSubject, { exact: true })).toHaveCount(0);
    await expect(inbox.getByRole('link', { name: /month-end-guide\.pdf/ })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 1000 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } finally {
    await browser.close();
  }
}
