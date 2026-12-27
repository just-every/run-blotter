import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium, expect } from '@playwright/test';
import { harness } from './harness.mjs';

const navigate = (page, name) => page.getByRole('navigation', { name: 'Workspace' }).getByRole('button', { name, exact: true }).click();

async function openJobs(browser, h, session) {
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  page.setDefaultTimeout(15_000);
  await page.context().addCookies(session.split('; ').map(cookie => {
    const at = cookie.indexOf('=');
    return { name: cookie.slice(0, at), value: cookie.slice(at + 1), url: h.origin };
  }));
  await page.goto(h.origin + '/app');
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.waitForURL('**/app');
  }
  await navigate(page, 'Jobs');
  return page;
}

test('WORK-005 / Jobs lists staff ownership and outstanding work in due-date order within each role’s access', async t => {
  const h = await harness();
  t.after(() => h.close());
  const pat = 'pat@example.test', lee = 'lee@example.test', riley = 'riley@example.test';
  for (const [email, name, role] of [[pat, 'Pat Morgan', 'preparer'], [lee, 'Lee Chen', 'preparer'], [riley, 'Riley Shah', 'reviewer']]) {
    await h.json('/team', { email, name, role }, h.owner);
    await h.json('/team/invite', { email }, h.owner);
  }
  const template = await h.json('/templates', {
    name: 'Monthly close', recurrence: 'monthly', steps: 'Reconcile accounts\nCheck totals', requests: 'Bank statement',
  }, h.owner);
  async function start(name, dueDate, preparerEmail, reviewerEmail) {
    const client = await h.json('/clients', { name }, h.owner);
    return h.json('/jobs', {
      clientId: client.id, templateId: template.id, periodStart: '2026-09-01',
      dueDate, dueNote: 'Agreed close date', preparerEmail, reviewerEmail,
    }, h.owner);
  }
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const owner = await openJobs(browser, h, h.owner);
  const preparer = await openJobs(browser, h, await h.login(pat));
  await expect(preparer.getByText('No jobs are assigned to you yet.')).toBeVisible();
  await navigate(owner, 'Inbox');
  await navigate(preparer, 'Inbox');

  const late = await start('Alder Books', '2026-10-24', lee, 'owner@example.test');
  const early = await start('Willow Press', '2026-10-10', pat, riley);
  const detail = await h.json('/jobs/' + early.id, undefined, h.owner);
  await h.json('/jobs/' + early.id + '/steps', { ordinal: 1, done: true }, h.owner);
  const request = '/requests/' + detail.requests[0].id;
  // FOLLOWUP-001. The preparer's next week follows the request through receipt and cover.
  const monday = new Date(detail.requests[0].updated_at);
  monday.setUTCDate(monday.getUTCDate() + 7 - (monday.getUTCDay() + 6) % 7);
  const week = monday.toISOString().slice(0, 10);
  const pending = async email => {
    const plan = await h.json(`/plan?week=${week}&email=${encodeURIComponent(email)}`, undefined, h.owner);
    return {
      days: plan.days.filter(d => d.items.some(i => i.job_id === early.id)).map(d => d.date),
      actions: plan.requests.filter(r => r.job_id === early.id).map(r => [r.id, r.nextAction]),
    };
  };
  const handOver = async preparerEmail => {
    const move = { jobIds: [early.id], preparerEmail };
    const { fingerprint } = await h.json('/bulk/reassign/preview', move, h.owner);
    await h.json('/bulk/reassign', { ...move, fingerprint }, h.owner);
  };
  await h.json('/plan', { jobId: early.id, day: week, email: pat }, h.owner);
  assert.deepEqual(await pending(pat), { days: [week], actions: [[detail.requests[0].id, 'collect']] });
  await h.json(request + '/files', { name: 'statement.txt', mime: 'text/plain', contentBase64: Buffer.from('Statement').toString('base64') }, h.owner);
  await handOver(lee);
  assert.deepEqual(await pending(pat), { days: [], actions: [] });
  assert.deepEqual(await pending(lee), { days: [], actions: [[detail.requests[0].id, 'review']] });
  const received = (await h.json('/queue', undefined, h.owner)).find(j => j.id === early.id);
  assert.deepEqual([received.open_requests, received.received_requests], [1, 1]);
  await h.json(request + '/decide', { decision: 'accept' }, h.owner);
  assert.deepEqual(await pending(lee), { days: [], actions: [] });
  await handOver(pat);
  assert.deepEqual(await pending(pat), { days: [week], actions: [] });

  await navigate(owner, 'Jobs');
  const table = owner.getByRole('table', { name: 'Jobs queue' });
  const column = label => table.locator(`td[data-label="${label}"]`);
  const clients = ['Willow Press', 'Alder Books'];
  await expect(column('Client')).toHaveText(clients);
  await expect(column('Due')).toHaveText([/Oct 10/, /Oct 24/]);
  await expect(column('Job')).toHaveText(Array(2).fill('Monthly close · Sep 2026'));
  await expect(column('Status')).toHaveText([/Open.*Planned/, /Open.*Planned/]);
  await expect(column('Preparer')).toHaveText(['Pat Morgan', 'Lee Chen']);
  await expect(column('Reviewer')).toHaveText(['Riley Shah', 'Principal']);
  await expect(column('Outstanding')).toHaveText(['1 step · 0 documents', '2 steps · 1 document']);

  const assignee = owner.getByLabel('Assignee', { exact: true });
  const from = owner.getByLabel('Due from', { exact: true }), to = owner.getByLabel('Due to', { exact: true });
  const [patQueue] = await Promise.all([
    owner.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/blotter/queue' && url.searchParams.get('assignee') === pat;
    }),
    assignee.selectOption(pat),
  ]);
  assert.deepEqual((await patQueue.json()).map(job => job.id), [early.id]);
  await expect(column('Client')).toHaveText([clients[0]]);
  await assignee.selectOption(lee);
  await expect(column('Client')).toHaveText([clients[1]]);
  await from.fill('2026-10-01');
  await to.fill('2026-10-10');
  await expect(owner.getByText('No jobs match these filters.')).toBeVisible();
  await owner.getByRole('button', { name: 'Clear filters' }).click();
  await expect(assignee).toHaveValue('');
  await expect(from).toHaveValue('');
  await expect(to).toHaveValue('');
  await expect(column('Client')).toHaveText(clients);
  await to.fill('2026-10-10');
  await expect(column('Client')).toHaveText([clients[0]]);
  await to.fill('');
  await from.fill('2026-10-24');
  await expect(column('Client')).toHaveText([clients[1]]);

  const reviewSession = await h.login(riley);
  const reviewer = await openJobs(browser, h, reviewSession);
  const reviewQueue = reviewer.getByRole('table', { name: 'Jobs queue' });
  await expect(reviewQueue.locator('td[data-label="Client"]')).toHaveText(clients);
  await reviewQueue.getByRole('row').filter({ hasText: 'Alder Books' }).getByRole('button', { name: 'View' }).click();
  await expect(reviewer.getByRole('heading', { name: 'Alder Books · Monthly close' })).toBeVisible();

  await navigate(preparer, 'Jobs');
  const myQueue = preparer.getByRole('table', { name: 'Jobs queue' });
  await expect(myQueue.locator('td[data-label="Client"]')).toHaveText([clients[0]]);
  const myAssignee = preparer.getByLabel('Assignee', { exact: true });
  await expect(myAssignee.locator(`option[value="${lee}"]`)).toHaveCount(0);
  await myAssignee.selectOption(riley);
  await expect(myQueue.locator('td[data-label="Client"]')).toHaveText([clients[0]]);
  const filtered = await preparer.request.get(h.origin + '/api/blotter/queue?assignee=' + lee);
  assert.equal(filtered.status(), 200);
  assert.deepEqual(await filtered.json(), []);
  assert.equal((await preparer.request.get(h.origin + '/api/blotter/jobs/' + late.id)).status(), 404);

  // Completing the earlier job moves it behind active work without removing it.
  const path = '/jobs/' + early.id;
  const remaining = detail.steps.find(step => step.ordinal !== 1);
  await h.json(path + '/steps', { ordinal: remaining.ordinal, done: true }, h.owner);
  const submitted = await h.json(path + '/submit', {}, h.owner);
  await h.json(path + '/review', { revision: submitted.job.revision, decision: 'signoff', note: 'Totals reconciled' }, reviewSession);
  await navigate(owner, 'Inbox');
  await navigate(owner, 'Jobs');
  await expect(column('Client')).toHaveText([...clients].reverse());
  await owner.getByLabel('Sort by', { exact: true }).selectOption('due');
  await expect(column('Client')).toHaveText(clients);

  await h.json('/access/people', { email: riley, readOnly: false, clientIds: [early.client_id] }, h.owner);
  await navigate(reviewer, 'Jobs');
  await expect(reviewQueue.locator('td[data-label="Client"]')).toHaveText([clients[0]]);
  await expect(reviewer.getByLabel('Assignee', { exact: true }).locator(`option[value="${lee}"]`)).toHaveCount(0);
});
