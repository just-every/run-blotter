import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './harness.mjs';
import { mobileTimeJourney } from './mobile-ui.mjs';

// Timers record today's date, so use a practice free of the closed period in the timesheet flow.
let h, reviewer, preparer, template;
before(async () => {
  h = await harness();
  for (const [email, name, role] of [['reviewer@example.test', 'Riley Reviewer', 'reviewer'], ['preparer@example.test', 'Pat Preparer', 'preparer']]) {
    await h.json('/team', { email, name, role }, h.owner);
    await h.json('/team/invite', { email }, h.owner);
  }
  reviewer = await h.login('reviewer@example.test');
  preparer = await h.login('preparer@example.test');
  await h.json('/clients/fields', { key: 'service_tier', label: 'Service tier', type: 'choice', choices: 'Essentials, Plus, Premier', required: true }, h.owner);
  await h.json('/team/rates', { scope: 'staff', email: 'preparer@example.test', rateCents: 13000, effectiveFrom: '2000-01-01' }, h.owner);
  template = await h.json('/templates', {
    name: 'Quarterly BAS', recurrence: 'quarterly', steps: 'Reconcile bank\nDraft BAS',
    requests: 'Bank statements\nSales invoices', feeCents: 33000,
  }, h.owner);
});
after(async () => { await h?.close(); });

test('TIME-001 timers and budgets: a timer survives a new session, stops into snapshotted time, restarts once at a time, and the job shows actual against its approved budget', async () => {
  const shop = await h.json('/clients', { name: 'Timber Yard Supplies', fields: { service_tier: 'Plus' } }, h.owner);
  const start = { clientId: shop.id, templateId: template.id, periodStart: '2026-10-01', dueDate: '2026-11-20', dueNote: 'Client calendar', preparerEmail: 'preparer@example.test', reviewerEmail: 'reviewer@example.test' };
  await h.json('/jobs', { ...start, budgetMinutes: 0 }, reviewer, 400);
  const work = await h.json('/jobs', { ...start, budgetMinutes: 60 }, reviewer);
  await h.json('/team/rates', { scope: 'client', clientId: shop.id, rateCents: 18000, effectiveFrom: '2026-01-01' }, h.owner);
  await h.json(`/jobs/${work.id}/timer`, { description: 'Bank reconciliation' }, '', 401);
  await h.json(`/jobs/${work.id}/timer`, { description: 'Bank reconciliation' }, h.owner);
  await h.json(`/jobs/${work.id}/timer`, { description: 'Second' }, h.owner, 409);
  // The timer lives on the server: a fresh sign-in sees it running and stops it.
  const later = await h.login('owner@example.test');
  const running = (await h.json('/jobs/' + work.id, undefined, later)).timer;
  assert.deepEqual([running.job_id, running.description], [work.id, 'Bank reconciliation']);
  await h.json('/timer/stop', {}, reviewer, 404);
  await new Promise(r => setTimeout(r, 1100));
  const first = await h.json('/timer/stop', {}, later);
  assert.deepEqual([first.minutes, first.date, first.amountCents], [1, running.started_at.slice(0, 10), Math.floor((first.rateCents + 30) / 60)]);
  await h.json('/timer/stop', {}, later, 404);
  // Restart, then discard: nothing is recorded for a discarded timer.
  await h.json(`/jobs/${work.id}/timer`, { description: 'Payroll check' }, later);
  await h.json('/timer/discard', {}, later);
  await h.json(`/jobs/${work.id}/timer`, { description: 'Payroll check' }, later);
  await h.json('/timer/stop', {}, later);
  await h.json(`/jobs/${work.id}/time`, { date: '2026-10-20', minutes: 70, description: 'Accounts payable review' }, later);
  const detail = await h.json('/jobs/' + work.id, undefined, reviewer);
  assert.deepEqual(detail.time.map(t => t.minutes).sort((a, b) => a - b), [1, 1, 70]);
  assert.deepEqual(detail.budget, { currency: 'USD', budgetMinutes: 60, actualMinutes: 72, actualCents: detail.time.reduce((s, t) => s + t.amount_cents, 0), varianceMinutes: 12 });
  // A preparer cannot time a job they cannot see.
  const hidden = await h.json('/jobs', { ...start, periodStart: '2026-07-01', preparerEmail: 'reviewer@example.test' }, h.owner);
  await h.json(`/jobs/${hidden.id}/timer`, { description: 'x' }, preparer, 404);
  await mobileTimeJourney();
});

test('TIME-001 billable status and tasks: non-billable time keeps its amount and budget but never reaches WIP, an export or the margin; corrections carry status and task; a rate change leaves prior amounts; others cannot edit', async () => {
  const yard = await h.json('/clients', { name: 'Kestrel Freight Co', fields: { service_tier: 'Plus' } }, h.owner);
  const work = await h.json('/jobs', { clientId: yard.id, templateId: template.id, periodStart: '2027-02-01', dueDate: '2027-03-20', dueNote: 'Client calendar', preparerEmail: 'preparer@example.test', reviewerEmail: 'reviewer@example.test', budgetMinutes: 120 }, reviewer);
  await h.json('/team/rates', { scope: 'client', clientId: yard.id, rateCents: 12000, effectiveFrom: '2027-01-01' }, h.owner);
  const log = (body, expected = 200) => h.json(`/jobs/${work.id}/time`, { date: '2027-02-02', ...body }, preparer, expected);
  await log({ minutes: 30, description: 'Unclear', billable: 'no' }, 400);
  await log({ minutes: 30, description: 'Unknown task', taskOrdinal: 99 }, 404);
  const billed = await log({ minutes: 60, description: 'Payroll reconciliation', taskOrdinal: 1 });
  const internal = await log({ minutes: 30, description: 'Internal training', billable: false });
  assert.deepEqual([billed.billable, billed.amountCents, internal.billable, internal.amountCents], [true, 12000, false, 6000]);
  // A rate change from March prices March time and leaves February's amounts as recorded.
  await h.json('/team/rates', { scope: 'client', clientId: yard.id, rateCents: 15000, effectiveFrom: '2027-03-01' }, h.owner);
  const march = await log({ date: '2027-03-01', minutes: 60, description: 'March close' });
  assert.equal(march.amountCents, 15000);
  // A timer started as non-billable records non-billable time.
  await h.json(`/jobs/${work.id}/timer`, { description: 'Firm admin', billable: false, taskOrdinal: 2 }, preparer);
  const timed = await h.json('/timer/stop', {}, preparer);
  assert.deepEqual([timed.billable, timed.taskOrdinal], [false, 2]);
  let detail = await h.json('/jobs/' + work.id, undefined, reviewer);
  assert.deepEqual(Object.fromEntries(detail.time.map(t => [t.description, [t.billable, t.amount_cents]])),
    { 'Payroll reconciliation': [1, 12000], 'Internal training': [0, 6000], 'March close': [1, 15000], 'Firm admin': [0, timed.amountCents] });
  assert.deepEqual(detail.time.map(t => t.task).sort(), ['Draft BAS', 'Reconcile bank', null, null].sort());
  assert.deepEqual([detail.budget.actualMinutes, detail.budget.varianceMinutes], [150 + timed.minutes, 30 + timed.minutes]);
  // Return both February entries; each correction keeps the entry's billable status unless the person changes it.
  await h.json('/timesheets/submit', { weekStart: '2027-02-01' }, preparer);
  for (const e of [billed, internal]) await h.json(`/time/${e.id}/review`, { decision: 'return', reason: 'Split the call out' }, reviewer);
  await h.json(`/time/${internal.id}/correct`, { minutes: 20, description: 'Internal training' }, reviewer, 403);
  const keptInternal = await h.json(`/time/${internal.id}/correct`, { minutes: 20, description: 'Internal training' }, preparer);
  const keptBilled = await h.json(`/time/${billed.id}/correct`, { minutes: 45, description: 'Payroll reconciliation' }, preparer);
  assert.deepEqual([keptInternal.billable, keptBilled.billable, keptBilled.amountCents, keptBilled.taskOrdinal], [false, true, 9000, 1]);
  const history = await h.json(`/time/${keptInternal.id}/history`, undefined, preparer);
  assert.match(history.audit.find(a => a.action === 'time.corrected').detail, new RegExp(`replaces ${internal.id} \\(2027-02-02, 30 min not billable`));
  await h.json(`/time/${keptInternal.id}/delete`, {}, preparer, 409);
  for (const e of [keptInternal, keptBilled]) await h.json(`/time/${e.id}/review`, { decision: 'approve' }, reviewer);
  await h.json(`/time/${keptInternal.id}/adjust`, { minutes: 10, reason: 'Extra session' }, preparer, 403);
  const adjustment = await h.json(`/time/${keptInternal.id}/adjust`, { minutes: 10, reason: 'Extra session' }, h.owner);
  // Only approved billable time is ready to bill: non-billable time and its adjustments stay out of WIP, exports and the margin.
  const lines = (await h.json('/billing', undefined, reviewer)).unbilled.filter(l => l.job_id === work.id);
  assert.deepEqual(lines.map(l => [l.source_key, l.amount_cents]), [['time:' + keptBilled.id, 9000]]);
  assert.match((await h.json('/exports', { title: 'Training', sourceKeys: ['time:' + keptInternal.id] }, reviewer, 409)).error, /Non-billable time cannot be billed/);
  await h.json('/exports', { title: 'Training adjustment', sourceKeys: ['adj:' + adjustment.id] }, reviewer, 409);
  detail = await h.json('/jobs/' + work.id, undefined, reviewer);
  assert.equal(detail.profitability.timeCents, 9000);
  assert.equal(detail.budget.actualMinutes, 45 + 20 + 10 + 60 + timed.minutes);
});
