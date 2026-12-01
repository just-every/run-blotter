// DUE-001 sourced US obligations and extensions, DUE-003 wider catalog and firm-defined deadlines,
// through the staff doors, agent key, archives and erasure journal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './harness.mjs';
import { filingReworkJourney, filingStatusJourney } from './filing-status-ui.mjs';

const b64 = s => Buffer.from(s).toString('base64');
const people = { preparerEmail: 'prep@example.test', reviewerEmail: 'reviewer@example.test' };
async function setup(h) {
  for (const [email, role] of [['reviewer@example.test', 'reviewer'], ['prep@example.test', 'preparer'], ['outside@example.test', 'preparer']]) {
    await h.json('/team', { email, name: email, role }, h.owner); await h.json('/team/invite', { email }, h.owner);
  }
  return { reviewer: await h.login('reviewer@example.test'), prep: await h.login('prep@example.test'), outside: await h.login('outside@example.test') };
}
const template = (h, name, recurrence) => h.json('/templates', { name, recurrence, steps: 'Prepare return', requests: 'Source records' }, h.owner);
const obligation = async (h, clientId, ruleKey, state, fiscalYearEnd = 12, internalDays = 0, who = h.owner) => (await h.json(`/clients/${clientId}/obligations`, { ruleKey, state, fiscalYearEnd, internalDays }, who)).id;
const start = (h, clientId, t, obligationId, periodStart) => h.json('/jobs', { clientId, templateId: t.id, obligationId, periodStart, ...people }, h.owner);
const deadline = async (h, jobId, who) => (await h.json('/jobs/' + jobId, undefined, who ?? h.owner)).deadline;

test('DUE-001 sourced obligations: five approved rule types for clients in two states and fiscal years, weekend/holiday shifts, a previewed source revision with disaster relief, extension and override kept apart, no filing without an acknowledgment, authority, audit, archive and erasure fencing', async () => {
  const h = await harness(), others = [];
  try {
    const { reviewer, prep, outside } = await setup(h);
    // Only the principal approves catalog rules; agents and staff cannot.
    const catalog = await h.json('/deadlines', undefined, h.owner);
    assert.ok(catalog.catalog.every(r => r.source.url.startsWith('https://') && r.version && r.effective && !r.approved));
    await h.json('/deadlines/rules/us-1040/approve', {}, reviewer, 403);
    const key = await h.json('/keys', { label: 'Assistant' }, h.owner), bearer = { authorization: 'Bearer ' + key.key };
    await h.json('/deadlines/rules/us-1040/approve', {}, '', 401, bearer);
    for (const rule of ['us-1040', 'us-1120s', 'us-1065', 'us-941', 'ca-sales', 'tx-sales']) await h.json(`/deadlines/rules/${rule}/approve`, {}, h.owner);
    await h.json('/deadlines/rules/us-1040/approve', {}, h.owner, 409);

    const ana = await h.json('/clients', { name: 'Ana Ruiz', entityType: 'individual' }, h.owner);
    const bay = await h.json('/clients', { name: 'Bay Partners LP', entityType: 'business' }, h.owner);
    const star = await h.json('/clients', { name: 'Lone Star Widgets Inc', entityType: 'business' }, h.owner);
    // Applicability: entity type, the rule's own state, approval.
    await h.json(`/clients/${ana.id}/obligations`, { ruleKey: 'us-1120s', state: 'CA' }, h.owner, 400);
    await h.json(`/clients/${bay.id}/obligations`, { ruleKey: 'tx-sales', state: 'CA' }, h.owner, 400);
    await h.json(`/clients/${bay.id}/obligations`, { ruleKey: 'us-1120', state: 'CA' }, h.owner, 409);
    await h.json(`/clients/${ana.id}/obligations`, { ruleKey: 'us-1040', state: 'CA' }, prep, 403);
    const o1040 = await obligation(h, ana.id, 'us-1040', 'CA', 12, 14, reviewer);
    const o1065 = await obligation(h, bay.id, 'us-1065', 'CA'), oCa = await obligation(h, bay.id, 'ca-sales', 'CA');
    const o1120s = await obligation(h, star.id, 'us-1120s', 'TX', 6), o941 = await obligation(h, star.id, 'us-941', 'TX'), oTx = await obligation(h, star.id, 'tx-sales', 'TX');
    const annual = await template(h, 'Annual return', 'annual'), quarterly = await template(h, 'Quarterly filing', 'quarterly'), monthly = await template(h, 'Monthly sales tax', 'monthly');

    const j1040 = await start(h, ana.id, annual, o1040, '2025-01-01'), j1065 = await start(h, bay.id, annual, o1065, '2025-01-01');
    const j1120s = await start(h, star.id, annual, o1120s, '2025-07-01'), j941 = await start(h, star.id, quarterly, o941, '2026-07-01');
    const jCa = await start(h, bay.id, quarterly, oCa, '2026-07-01'), jTx = await start(h, star.id, monthly, oTx, '2026-10-01');
    // The fiscal year must match: a June year end starts in July.
    assert.match((await h.json('/jobs', { clientId: star.id, templateId: annual.id, obligationId: o1120s, periodStart: '2025-01-01', ...people }, h.owner, 400)).error, /ending in month 6/);
    await h.json('/jobs', { clientId: star.id, templateId: monthly.id, obligationId: o1120s, periodStart: '2025-07-01', ...people }, h.owner, 400);
    const due = Object.fromEntries(await Promise.all(Object.entries({ j1040, j1065, j1120s, j941, jCa, jTx }).map(async ([k, j]) => [k, await deadline(h, j.id)])));
    assert.deepEqual(Object.fromEntries(Object.entries(due).map(([k, d]) => [k, d.original_due])),
      { j1040: '2026-04-15', j1065: '2026-03-16', j1120s: '2026-09-15', j941: '2026-11-02', jCa: '2026-11-02', jTx: '2026-11-20' });
    assert.equal(due.j1065.statutory_due, '2026-03-15'); assert.match(due.j1065.shift_note, /2026-03-15 is a Sunday/);
    assert.match(due.j941.shift_note, /2026-10-31 is a Saturday/);
    assert.equal(due.j1040.internal_due, '2026-04-01', 'Internal target 14 days earlier');
    assert.equal(j1040.due_date, '2026-04-15'); assert.match(j1040.due_note, /Publication 509.*us-1040 v2026\.1/);
    assert.equal(due.jCa.source_url.startsWith('https://www.cdtfa.ca.gov/'), true); assert.equal(due.jTx.source_url, 'https://comptroller.texas.gov/taxes/sales/');
    // A weekend and holiday case: 15 April 2028 is a Saturday and the observed DC Emancipation Day is Monday 17 April.
    const shifted = await h.json('/deadlines/calculate', { obligationId: o1040, periodStart: '2027-01-01' }, prep);
    assert.deepEqual([shifted.statutory, shifted.original, shifted.extensionDue], ['2028-04-15', '2028-04-18', '2028-10-16']);
    assert.match(shifted.shiftNote, /Saturday.*Sunday.*DC Emancipation Day/);

    // Unassigned staff cannot see or act on a job's deadline; overrides need a reviewer or the principal and a reason.
    await h.json('/jobs/' + j1065.id, undefined, outside, 404);
    await h.json(`/clients/${bay.id}/obligations`, undefined, outside, 404);
    await h.json('/deadlines/calculate', { obligationId: o1065, periodStart: '2026-01-01' }, outside, 404);
    await h.json(`/jobs/${j1065.id}/deadline/extension`, {}, outside, 404);
    await h.json(`/jobs/${j1065.id}/deadline/override`, { date: '2026-03-06', reason: 'Early' }, prep, 403);
    await h.json(`/jobs/${j1065.id}/deadline/override`, { date: '2026-03-06' }, reviewer, 400);
    const overridden = await h.json(`/jobs/${j1065.id}/deadline/override`, { date: '2026-03-06', reason: 'Partner wants it filed before the K-1 meeting' }, reviewer);
    assert.deepEqual([overridden.override_due, overridden.original_due], ['2026-03-06', '2026-03-16']);

    // Import a source revision: a CA disaster postponement and a re-published 941 rule. Preview lists the affected jobs first.
    const revision = { version: '2026.2', effective: '2026-02-01', source: { url: 'https://www.irs.gov/newsroom/tax-relief-in-disaster-situations', title: 'IRS: Tax relief in disaster situations' },
      relief: [{ title: 'IRS CA-2026-01 winter storm relief', jurisdiction: 'US', states: ['CA'], from: '2026-01-20', to: '2026-10-14', postponedTo: '2026-10-15', rules: [] }],
      rules: [{ key: 'us-941', source: { url: 'https://www.irs.gov/instructions/i941', title: 'IRS: Instructions for Form 941 (Rev. March 2026)' } }] };
    await h.json('/deadlines/revisions/preview', { revision }, reviewer, 403);
    await h.json('/deadlines/revisions/preview', { revision: { ...revision, source: { url: 'http://example.test', title: 'x' } } }, h.owner, 400);
    const preview = await h.json('/deadlines/revisions/preview', { revision }, h.owner);
    const lines = Object.fromEntries(preview.lines.map(l => [l.jobId, l]));
    assert.deepEqual(Object.keys(lines).sort(), [j1040.id, j1065.id, j941.id].sort(), 'Only CA federal jobs and the re-published rule are affected');
    assert.deepEqual(lines[j1040.id].external, ['2026-04-15', '2026-10-15']);
    assert.equal(lines[j1065.id].keepsWorkingDate, true);
    assert.deepEqual([lines[j941.id].external, lines[j941.id].toVersion], [['2026-11-02', '2026-11-02'], '2026.2']);
    assert.equal((await deadline(h, j1040.id)).original_due, '2026-04-15', 'Nothing changes before approval');
    await h.json('/deadlines/revisions', { revision, fingerprint: 'stale' }, h.owner, 409);
    const approved = await h.json('/deadlines/revisions', { revision, fingerprint: preview.fingerprint }, h.owner);
    assert.equal(approved.recalculated, 3);
    await h.json('/deadlines/revisions/preview', { revision }, h.owner, 409);
    const after1040 = await deadline(h, j1040.id), after1065 = await h.json('/jobs/' + j1065.id, undefined, h.owner);
    assert.deepEqual([after1040.original_due, after1040.relief_due, after1040.internal_due, after1040.relief_title], ['2026-04-15', '2026-10-15', '2026-10-01', 'IRS CA-2026-01 winter storm relief']);
    assert.equal((await h.json('/jobs/' + j1040.id, undefined, h.owner)).job.due_date, '2026-10-15');
    assert.deepEqual([after1065.job.due_date, after1065.deadline.relief_due, after1065.deadline.original_due], ['2026-03-06', '2026-10-15', '2026-03-16'], 'The override keeps the working date; calculated dates stay distinct');
    assert.equal((await deadline(h, j941.id)).rule_version, '2026.2');
    assert.equal((await deadline(h, j1120s.id)).original_due, '2026-09-15', 'A TX client is outside the CA relief');

    // Extension work stays open until the agency acknowledgment is recorded; a finished checklist never claims a filing.
    const ext = await h.json(`/jobs/${j1120s.id}/deadline/extension`, {}, prep);
    assert.deepEqual([ext.original_due, ext.extension_due, ext.extension_form, ext.extension_recorded_by], ['2026-09-15', '2027-03-15', '7004', 'prep@example.test']);
    assert.equal((await h.json('/jobs/' + j1120s.id, undefined, prep)).job.due_date, '2027-03-15');
    await h.json(`/jobs/${j1120s.id}/deadline/extension`, {}, prep, 409);
    let detail = await h.json('/jobs/' + j1120s.id, undefined, prep);
    const request = detail.requests[0];
    await h.json(`/requests/${request.id}/files`, { name: 'tb.csv', mime: 'text/csv', contentBase64: b64('account,balance') }, prep);
    const ack = await h.json(`/requests/${request.id}/files`, { name: 'irs-ack-1120s.txt', mime: 'text/plain', contentBase64: b64('Submission 12345620270101abc accepted') }, prep);
    await h.json(`/requests/${request.id}/decide`, { decision: 'accept' }, prep);
    for (const s of detail.steps) await h.json(`/jobs/${j1120s.id}/steps`, { ordinal: s.ordinal, done: true }, prep);
    detail = await h.json(`/jobs/${j1120s.id}/submit`, { revision: (await h.json('/jobs/' + j1120s.id, undefined, prep)).job.revision }, prep);
    assert.match((await h.json(`/jobs/${j1120s.id}/review`, { revision: detail.job.revision, decision: 'signoff', note: 'Reviewed' }, reviewer, 409)).error, /filing acknowledgment/);
    assert.equal(detail.deadline.filing, 'no filing evidence recorded');
    await h.json(`/jobs/${j1120s.id}/deadline/filing`, { fileId: 'not-on-this-job', submissionId: 'x', acceptedOn: '2027-03-01' }, prep, 404);
    const filed = await h.json(`/jobs/${j1120s.id}/deadline/filing`, { fileId: ack.id, submissionId: '12345620270101abc', acceptedOn: '2027-03-02' }, prep);
    assert.match(filed.filing, /acknowledged by the agency \(practitioner-recorded\)/);
    detail = await h.json(`/jobs/${j1120s.id}/review`, { revision: detail.job.revision, decision: 'signoff', note: 'Reviewed' }, reviewer);
    assert.equal(detail.job.status, 'signed_off');
    detail = await h.json('/jobs/' + jTx.id, undefined, prep);
    await h.json(`/requests/${detail.requests[0].id}/files`, { name: 'oct.csv', mime: 'text/csv', contentBase64: b64('sales,1') }, prep);
    await h.json(`/requests/${detail.requests[0].id}/decide`, { decision: 'accept' }, prep);
    for (const s of detail.steps) await h.json(`/jobs/${jTx.id}/steps`, { ordinal: s.ordinal, done: true }, prep);
    detail = await h.json(`/jobs/${jTx.id}/submit`, { revision: (await h.json('/jobs/' + jTx.id, undefined, prep)).job.revision }, prep);
    detail = await h.json(`/jobs/${jTx.id}/review`, { revision: detail.job.revision, decision: 'signoff', note: 'Checked' }, reviewer);
    assert.deepEqual([detail.job.status, detail.deadline.filing], ['signed_off', 'no filing evidence recorded'], 'Sign-off does not claim a filing');

    // Roll forward carries the obligation to the next period's calculated date.
    const next = await h.json(`/jobs/${j1040.id}/roll-forward`, {}, h.owner);
    assert.deepEqual([next.due_date, (await deadline(h, next.id)).original_due], ['2027-04-15', '2027-04-15']);

    // Attribution: each decision names its person in the client's history.
    const history = (await h.json(`/clients/${ana.id}/history`, undefined, h.owner)).history.map(e => `${e.action} ${e.actor}`);
    for (const line of ['deadline.obligation_added reviewer@example.test', 'deadline.recalculated owner@example.test']) assert.ok(history.includes(line), line);
    assert.ok((await h.json(`/clients/${bay.id}/history`, undefined, h.owner)).history.some(e => e.action === 'deadline.overridden' && e.actor === 'reviewer@example.test'));

    // Revocation: a deactivated reviewer's session can no longer override.
    await h.json('/team', { email: 'reviewer@example.test', name: 'reviewer@example.test', role: 'reviewer', active: false }, h.owner);
    await h.json(`/jobs/${jCa.id}/deadline/override`, { date: '2026-10-20', reason: 'Late' }, reviewer, 401);

    // Archives carry rules, revisions, relief and job dates; erasing the acknowledgment fences older archives.
    const archive = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const target = await harness(); others.push(target);
    await target.json('/restore', { archive, confirm:'RESTORE',acknowledge: 'erasure history unverified: supply your latest erasure journal' }, target.owner);
    const restored = await target.json('/deadlines', undefined, target.owner);
    assert.deepEqual([restored.revisions.map(r => r.version), restored.relief.map(r => r.postponedTo), restored.catalog.filter(r => r.approved).length], [['2026.2'], ['2026-10-15'], 6]);
    assert.deepEqual(await deadline(target, j1040.id), after1040);
    await h.json(`/files/${ack.id}/erase`, { confirm: 'irs-ack-1120s.txt', reason: 'Client asked' }, h.owner);
    const erased = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    assert.ok(!erased.includes(b64('Submission 12345620270101abc accepted')));
    assert.equal((await deadline(h, j1120s.id)).filing_submission_id, '12345620270101abc', 'The acknowledgment record keeps its attribution');
    const stale = await harness(); others.push(stale);
    assert.match((await stale.json('/restore', { archive, journal: erased, confirm: 'RESTORE' }, stale.owner, 409)).error, /erasure/);
  } finally { await h.close(); for (const o of others) await o.close(); }
});

test('DUE-001 North Carolina E-500: approved rule supplies dates and provenance to assigned monthly jobs', async () => {
  const h = await harness();
  try {
    const { reviewer, prep, outside } = await setup(h);
    const ruleKey = 'nc-sales';
    const sourceUrl = 'https://www.ncdor.gov/taxes-forms/sales-and-use-tax/sales-and-use-tax-filing-requirements-payment-options/filing-frequency-and-due-dates';
    const client = await h.json('/clients', { name: 'Harbor Taco Co.', entityType: 'business', state: 'NC' }, h.owner);
    const other = await h.json('/clients', { name: 'Other NC Company', entityType: 'business', state: 'NC' }, h.owner);
    const monthly = await template(h, 'Monthly sales tax', 'monthly');

    const { catalog } = await h.json('/deadlines', undefined, h.owner);
    const nc = catalog.find(rule => rule.key === ruleKey);
    assert.ok(nc, 'The deadline catalog offers the homepage’s E-500 rule');
    assert.deepEqual([nc.form, nc.jurisdiction, nc.frequency, nc.approved], ['E-500', 'NC', 'monthly', false]);
    assert.deepEqual([nc.source.url, nc.version, nc.effective], [sourceUrl, '2026.1', '2026-01-01']);
    await h.json(`/clients/${client.id}/obligations`, { ruleKey, state: 'NC' }, h.owner, 409);
    await h.json(`/deadlines/rules/${ruleKey}/approve`, {}, reviewer, 403);
    await h.json(`/deadlines/rules/${ruleKey}/approve`, {}, h.owner);
    await h.json(`/clients/${client.id}/obligations`, { ruleKey, state: 'TX' }, h.owner, 400);
    const obligationId = await obligation(h, client.id, ruleKey, 'NC');

    const recurrence = { clientId: client.id, templateId: monthly.id, obligationId, firstPeriod: '2026-09-01', endPeriod: '2026-11-01', leadMonths: 1, ...people };
    await h.json('/rules/preview', { ...recurrence, clientId: other.id }, h.owner, 409);
    const { schedule } = await h.json('/rules/preview', recurrence, h.owner);
    const periods = [['2026-09-01', '2026-10-20'], ['2026-10-01', '2026-11-20'], ['2026-11-01', '2026-12-21']];
    assert.deepEqual(schedule.map(p => [p.periodStart, p.dueDate]), periods);
    assert.equal(schedule[0].createOn, '2026-08-01');
    const rule = await h.json('/rules', recurrence, h.owner);
    await h.scheduled('2026-08-17T17:00:00Z');
    const firstRun = await h.json('/rules', undefined, h.owner);
    assert.deepEqual(firstRun.held.filter(p => p.rule_id === rule.id).map(p => p.period_start), ['2026-09-01']);
    await h.scheduled('2026-10-17T17:00:00Z');
    const { held } = await h.json('/rules', undefined, h.owner);
    const generated = held.filter(p => p.rule_id === rule.id && p.kind === 'generated');
    const details = await Promise.all(generated.map(p => h.json('/jobs/' + p.job_id, undefined, prep)));
    assert.deepEqual(details.map(({ job }) => [job.period_start, job.due_date]), periods);
    for (const { job, deadline: due } of details) {
      assert.deepEqual([job.client_id, job.preparer_email, job.reviewer_email], [client.id, people.preparerEmail, people.reviewerEmail]);
      assert.deepEqual([due.obligation_id, due.rule_key, due.source_url, due.source_title, due.rule_version],
        [obligationId, ruleKey, sourceUrl, nc.source.title, '2026.1']);
    }
    const weekend = details[2].deadline;
    assert.deepEqual([weekend.statutory_due, weekend.original_due], ['2026-12-20', '2026-12-21']);
    assert.match(weekend.shift_note, /2026-12-20 is a Sunday/);
    await h.json('/jobs/' + generated[0].job_id, undefined, outside, 404);
  } finally { await h.close(); }
});

test('DUE-003 wider catalog and firm rules: 1040-ES installments with a weekend shift, January 31 W-2 and 1099-NEC, FBAR with its automatic October extension, a firm rule 15 days after month end labeled firm-defined, and a previewed source revision', async () => {
  const h = await harness();
  try {
    const { prep } = await setup(h);
    for (const rule of ['us-1040es', 'us-w2', 'us-1099nec', 'us-fbar', 'us-1120', 'us-1041', 'us-990', 'us-940', 'us-1099misc', 'us-1120w', 'ca-de9', 'tx-c3', 'tx-franchise', 'de-annual-report']) await h.json(`/deadlines/rules/${rule}/approve`, {}, h.owner);
    await h.json('/deadlines/firm-rules', { name: 'Monthly close package', frequency: 'monthly', type: 'days-after-period-end', days: 15 }, prep, 403);
    await h.json('/deadlines/firm-rules', { name: 'Bad', frequency: 'monthly', type: 'every-full-moon' }, h.owner, 400);
    const firm = await h.json('/deadlines/firm-rules', { name: 'Monthly close package', frequency: 'monthly', type: 'days-after-period-end', days: 15, source: 'Engagement letter, section 3' }, h.owner);
    const board = await h.json('/deadlines/firm-rules', { name: 'Board pack', frequency: 'quarterly', type: 'nth-weekday', n: 2, weekday: 2, months: 1 }, h.owner);
    const books = await h.json('/deadlines/firm-rules', { name: 'Year-end books to the firm', frequency: 'annual', type: 'fixed', month: 2, day: 10 }, h.owner);
    const listed = await h.json('/deadlines', undefined, h.owner);
    assert.equal(listed.catalog.filter(r => r.approved).length, 14);
    assert.deepEqual(listed.firmRules.map(r => r.jurisdiction), ['Firm', 'Firm', 'Firm']);

    const lee = await h.json('/clients', { name: 'Lee Park', entityType: 'individual' }, h.owner);
    const acme = await h.json('/clients', { name: 'Acme Corp', entityType: 'business' }, h.owner);
    const add = (clientId, ruleKey, state, fiscalYearEnd = 12) => h.json(`/clients/${clientId}/obligations`, { ruleKey, state, fiscalYearEnd }, h.owner).then(r => r.id);
    const calc = (obligationId, periodStart) => h.json('/deadlines/calculate', { obligationId, periodStart }, h.owner);
    const es = await add(lee.id, 'us-1040es', 'NY'), fbar = await add(lee.id, 'us-fbar', 'NY');
    const w2 = await add(acme.id, 'us-w2', 'DE', 6), nec = await add(acme.id, 'us-1099nec', 'DE'), close = await add(acme.id, firm.key, 'DE');
    const boardO = await add(acme.id, board.key, 'DE'), booksO = await add(acme.id, books.key, 'DE');

    // 1040-ES: four installments; 15 June 2025 is a Sunday, 15 January 2028 a Saturday before Martin Luther King Jr. Day.
    const installments = await Promise.all(['2025-01-01', '2025-04-01', '2025-07-01', '2025-10-01'].map(p => calc(es, p)));
    assert.deepEqual(installments.map(i => i.original), ['2025-04-15', '2025-06-16', '2025-09-15', '2026-01-15']);
    assert.match(installments[1].shiftNote, /2025-06-15 is a Sunday/);
    const january = await calc(es, '2027-10-01');
    assert.deepEqual([january.statutory, january.original], ['2028-01-15', '2028-01-18']);
    assert.match(january.shiftNote, /Saturday.*Sunday.*Martin Luther King Jr\. Day/);
    // W-2 and 1099-NEC are calendar-year forms due January 31 (a Saturday in 2026), whatever the client's fiscal year.
    for (const o of [w2, nec]) { const d = await calc(o, '2025-01-01'); assert.deepEqual([d.statutory, d.original], ['2026-01-31', '2026-02-02']); }
    // FBAR: April 15 with the automatic extension to October 15, labeled automatic.
    const f = await calc(fbar, '2025-01-01');
    assert.deepEqual([f.original, f.extensionDue, f.extensionAutomatic, f.extensionForm, f.external], ['2026-04-15', '2026-10-15', true, 'none required', '2026-10-15']);
    assert.match(f.source.url, /^https:\/\/www\.fincen\.gov\//);
    // The firm rule: 15 days after month end (a Sunday moves to Monday), firm-defined, never an agency deadline.
    const c = await calc(close, '2026-10-01');
    assert.deepEqual([c.statutory, c.original, c.kind, c.source.title, c.source.url], ['2026-11-15', '2026-11-16', 'firm', 'Engagement letter, section 3', '']);
    assert.deepEqual([(await calc(boardO, '2026-07-01')).original, (await calc(booksO, '2025-01-01')).original], ['2026-10-13', '2026-02-10'], 'Second Tuesday after the quarter; the first 10 February after the year');
    const monthly = await h.json('/templates', { name: 'Monthly close', recurrence: 'monthly', steps: 'Close books', requests: 'Bank statements' }, h.owner);
    const closeJob = await h.json('/jobs', { clientId: acme.id, templateId: monthly.id, obligationId: close, periodStart: '2026-10-01', ...people }, h.owner);
    assert.deepEqual([closeJob.due_date, closeJob.due_note], ['2026-11-16', 'Firm-defined deadline: Monthly close package']);
    const annual = await h.json('/templates', { name: 'FBAR', recurrence: 'annual', steps: 'File FBAR', requests: 'Account statements' }, h.owner);
    const fbarJob = await h.json('/jobs', { clientId: lee.id, templateId: annual.id, obligationId: fbar, periodStart: '2025-01-01', ...people }, h.owner);
    assert.equal(fbarJob.due_date, '2026-10-15', 'The automatic extension sets the working date');
    await h.json(`/jobs/${fbarJob.id}/deadline/extension`, {}, prep, 409);
    const quarterly = await h.json('/templates', { name: 'Estimates', recurrence: 'quarterly', steps: 'Compute estimate', requests: 'Year-to-date income' }, h.owner);
    const esJob = await h.json('/jobs', { clientId: lee.id, templateId: quarterly.id, obligationId: es, periodStart: '2026-01-01', ...people }, h.owner);
    assert.equal(esJob.due_date, '2026-04-15');

    // A source revision moves the 1040-ES dates; the preview lists the affected job before approval and the firm rule is untouched.
    const revision = { version: '2026.3', effective: '2026-03-01', source: { url: 'https://www.irs.gov/forms-pubs/about-form-1040-es', title: 'IRS: Form 1040-ES (2026)' },
      rules: [{ key: 'us-1040es', due: { type: 'installments', offsets: [3, 5, 8, 12], day: 16 }, source: { url: 'https://www.irs.gov/forms-pubs/about-form-1040-es', title: 'IRS: Form 1040-ES (2026), revised' } }] };
    const preview = await h.json('/deadlines/revisions/preview', { revision }, h.owner);
    assert.deepEqual(preview.lines.map(l => [l.jobId, ...l.external]), [[esJob.id, '2026-04-15', '2026-04-17']], '16 April 2026 is DC Emancipation Day');
    assert.equal((await h.json('/jobs/' + esJob.id, undefined, h.owner)).job.due_date, '2026-04-15');
    await h.json('/deadlines/revisions', { revision, fingerprint: preview.fingerprint }, h.owner);
    const after = await h.json('/jobs/' + esJob.id, undefined, h.owner);
    assert.deepEqual([after.job.due_date, after.deadline.statutory_due, after.deadline.rule_version, after.deadline.source_title], ['2026-04-17', '2026-04-16', '2026.3', 'IRS: Form 1040-ES (2026), revised']);
    assert.match(after.deadline.shift_note, /2026-04-16 is DC Emancipation Day/);
    const firmJob = await h.json('/jobs/' + closeJob.id, undefined, h.owner);
    assert.deepEqual([firmJob.job.due_date, firmJob.deadline.kind, firmJob.deadline.rule_version], ['2026-11-16', 'firm', 'firm']);
    assert.ok((await h.json(`/clients/${lee.id}/history`, undefined, h.owner)).history.some(e => e.action === 'deadline.recalculated' && e.actor === 'owner@example.test'));

    // A WORK-002 recurrence rule takes each period's due date from the obligation, in its preview and the jobs the scheduler creates.
    const rule = { clientId: acme.id, templateId: monthly.id, obligationId: close, firstPeriod: '2026-11-01', leadMonths: 0, ...people };
    await h.json('/rules/preview', { ...rule, obligationId: es }, h.owner, 409);
    assert.deepEqual((await h.json('/rules/preview', rule, h.owner)).schedule.slice(0, 2).map(p => [p.periodStart, p.dueDate]), [['2026-11-01', '2026-12-15'], ['2026-12-01', '2027-01-15']]);
    await h.json('/rules', rule, h.owner);
    await h.scheduled('2027-01-03T17:00:00Z');
    const generated = (await h.json('/state', undefined, h.owner)).jobs.filter(j => j.client_name === 'Acme Corp' && j.period_start >= '2026-11-01').map(j => [j.period_start, j.due_date]).sort();
    assert.deepEqual(generated, [['2026-11-01', '2026-12-15'], ['2026-12-01', '2027-01-15'], ['2027-01-01', '2027-02-16']], '15 February 2027 is Washington\'s Birthday');
  } finally { await h.close(); }
});

// One sanity journey covers the native no-status fallback and its data lifecycle.
const filingDoor = job => `/jobs/${job.id}/filing-status`;
async function fallbackFile(h, job, bytes = 'synthetic-blotter-20 agency acceptance') {
  const detail = await h.json('/jobs/' + job.id, undefined, h.owner);
  const name = 'synthetic-blotter-20.txt';
  return { ...await h.json(`/requests/${detail.requests[0].id}/files`, { name, mime: 'text/plain', contentBase64: b64(bytes) }, h.owner), name };
}
async function finishFallbackJob(h, job, prep, reviewer) {
  let d = await h.json('/jobs/' + job.id, undefined, prep);
  for (const request of d.requests.filter(r => r.status !== 'accepted')) await h.json(`/requests/${request.id}/decide`, { decision: 'accept' }, prep);
  for (const step of d.steps.filter(s => !s.done_at)) await h.json(`/jobs/${job.id}/steps`, { ordinal: step.ordinal, done: true }, prep);
  d = await h.json(`/jobs/${job.id}/submit`, { revision: (await h.json('/jobs/' + job.id, undefined, prep)).job.revision }, prep);
  await h.json(`/jobs/${job.id}/review`, { revision: d.job.revision, decision: 'signoff', note: 'Reviewed the original' }, reviewer);
}

test('Practitioner rejection reopens a signed-off return once and preserves both acknowledgments after acceptance', async () => {
  const h = await harness();
  const copies = [];
  try {
    const { prep, reviewer, outside } = await setup(h);
    await h.json('/deadlines/rules/us-1040/approve', {}, h.owner);
    const client = await h.json('/clients', { name: 'Synthetic rework taxpayer', entityType: 'individual' }, h.owner);
    const annual = await template(h, 'Annual return', 'annual'), o = await obligation(h, client.id, 'us-1040', 'CA');
    const target = await start(h, client.id, annual, o, '2025-01-01');
    const previous = await start(h, client.id, annual, o, '2024-01-01');
    const file = await fallbackFile(h, target);
    const rework = await h.json('/sub-statuses', { stage: 'in_progress', name: 'Rework', workTypeIds: [target.work_type_id] }, h.owner);
    await h.json(`/jobs/${target.id}/deadline/override`, { date: '2026-04-13', reason: 'Original working target' }, h.owner);
    await finishFallbackJob(h, target, prep, reviewer);
    const detail = (job = target) => h.json('/jobs/' + job.id, undefined, h.owner);
    const before = await detail(), prior = (await detail(previous)).job;
    assert.equal(before.job.status, 'signed_off');
    const read = (worker = h) => worker.json(filingDoor(target), undefined, worker.owner);
    const base = (await read()).return;
    const fallback = { ...base, stack: 'UltraTax CS', noStatus: true, noStatusDeclaration: 'The stack exposes no status for this return.' };
    const attachment = (name, content) => ({ name, mime: 'text/plain', contentBase64: b64(content) });
    const rejection = { ...fallback, status: 'rejected', submissionId: 'SYNTHETIC-REJECT-1', rejectedOn: '2026-04-09', rejectCode: 'IND-031-04', attachment: attachment('synthetic-rejection.txt', 'Synthetic agency rejection') };
    const acceptance = { ...fallback, status: 'accepted', submissionId: 'SYNTHETIC-ACCEPT-2', acceptedOn: '2026-04-10', attachment: attachment('synthetic-acceptance.txt', 'Synthetic agency acceptance') };
    await h.json(filingDoor(target), rejection, outside, 404);
    await h.json(filingDoor(target), { ...rejection, rejectCode: '' }, prep, 400);
    await h.json(filingDoor(target), { ...rejection, taxYear: 2024 }, prep, 409);
    assert.deepEqual((await detail()).requests, before.requests, 'Invalid evidence leaves no attachment');
    assert.deepEqual((await read()).acknowledgments, []);
    let rejectionFile;
    await filingReworkJourney(h, { rejection, acceptance, afterRejection: async () => {
      const first = await read();
      rejectionFile = first.source.fileId;
      assert.equal(await (await h.request('/api/blotter/files/' + rejectionFile, undefined, h.owner)).text(), 'Synthetic agency rejection');
      const replays = await Promise.all([h.json(filingDoor(target), rejection, prep), h.json(filingDoor(target), rejection, prep)]);
      assert.deepEqual(replays, [first, first]);
      await h.json(filingDoor(target), { ...rejection, rejectCode: 'R-OTHER' }, prep, 409);
      await h.json(filingDoor(target), { ...rejection, attachment: attachment('synthetic-rejection.txt', 'Different original') }, prep, 409);
      await h.json(filingDoor(target), { ...acceptance, acceptedOn: '2026-04-08' }, prep, 409);
      await h.json(`/jobs/${target.id}/deadline/filing`, { fileId: file.id, submissionId: acceptance.submissionId, acceptedOn: acceptance.acceptedOn }, prep, 409);
      const reopened = await detail();
      assert.equal(reopened.requests.length, before.requests.length + 1, 'Only the first rejection saves an attachment');
      assert.deepEqual([reopened.job.status, reopened.job.open_stage, reopened.job.sub_status_id, reopened.job.signed_off_at], ['open', 'in_progress', rework.id, null]);
      assert.equal(reopened.job.due_date, before.job.due_date);
      assert.deepEqual(reopened.deadline, before.deadline);
      assert.equal(reopened.statusHistory.filter(e => e.from_stage === 'completed' && e.to_sub_status_id === rework.id).length, 1);
      assert.deepEqual((await detail(previous)).job, prior);
      const survivor = await h.json('/clients', { name: client.name, entityType: 'individual' }, h.owner);
      const merge = await h.json('/clients/merge', { survivor: survivor.id, merged: client.id }, h.owner);
      const merged = await read();
      assert.equal(merged.return.clientId, survivor.id);
      assert.deepEqual(merged.source, first.source, 'An authorized merge keeps the recorded return identity');
      assert.deepEqual(await h.json(filingDoor(target), { ...rejection, clientId: survivor.id }, prep), merged);
      await h.json(`/clients/merges/${merge.id}/undo`, {}, h.owner);
      assert.deepEqual(await read(), first);
    } });
    const current = await read();
    assert.equal(current.status, 'accepted');
    assert.deepEqual(await h.json(filingDoor(target), acceptance, prep), current);
    assert.deepEqual(await h.json(filingDoor(target), rejection, prep), current);
    assert.deepEqual(current.acknowledgments.map(a => [a.status, a.submissionId, a.fileId, a.rejectCode]), [
      ['rejected', rejection.submissionId, rejectionFile, rejection.rejectCode], ['accepted', acceptance.submissionId, current.source.fileId, null],
    ]);
    const after = await detail();
    assert.equal(after.requests.length, before.requests.length + 2);
    assert.equal(after.job.due_date, before.job.due_date);
    assert.equal(after.job.status, 'open', 'Acceptance records filing without signing off rework');
    const history = (await h.json(`/clients/${client.id}/history?kind=deadlines`, undefined, h.owner)).history.filter(e => e.object_id === target.id);
    for (const action of ['deadline.filing_rejected', 'deadline.filing_reopened', 'deadline.filing_recorded'])
      assert.equal(history.filter(event => event.action === action && event.actor === 'owner@example.test').length, 1);
    await finishFallbackJob(h, target, prep, reviewer);
    await fallbackFile(h, previous);
    await finishFallbackJob(h, previous, prep, reviewer);
    const archive = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const copy = await harness(); copies.push(copy);
    await copy.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, copy.owner);
    assert.deepEqual(await read(copy), current);
    assert.deepEqual(await copy.json(filingDoor(target), rejection, copy.owner), current);
    assert.equal(await (await copy.request('/api/blotter/files/' + rejectionFile, undefined, copy.owner)).text(), 'Synthetic agency rejection');
    assert.equal(await (await copy.request('/api/blotter/files/' + current.source.fileId, undefined, copy.owner)).text(), 'Synthetic agency acceptance');
    const filingRows = source => source.trim().split('\n').map(line => JSON.parse(line)).filter(part => part.kind === 'part')
      .flatMap(part => part.items).filter(item => item.kind === 'row' && ['b_filing_status', 'b_filing_rejections'].includes(item.table));
    const restored = await (await copy.request('/api/blotter/backup', undefined, copy.owner)).text();
    assert.equal(filingRows(archive).length, 2);
    assert.deepEqual(filingRows(restored), filingRows(archive), 'Every filing field survives native restore');
    await h.json(`/clients/${client.id}/lifecycle`, { lifecycle: 'archived', revision: (await h.json(`/clients/${client.id}/detail`, undefined, h.owner)).revision }, h.owner);
    const preview = await h.json(`/clients/${client.id}/erasure/preview`, undefined, h.owner);
    assert.deepEqual(preview.blockers, []);
    assert.equal(preview.retained.find(item => item.key === 'filing_rejections').count, 1);
    const receipt = await h.json(`/clients/${client.id}/erasure`, { planHash: preview.planHash, confirm: client.name, reason: 'Synthetic client erasure' }, h.owner);
    assert.equal(receipt.retained.exceptions.find(item => item.key === 'filing_rejections').count, 1);
    await h.json(filingDoor(target), undefined, h.owner, 404);
    await h.json(filingDoor(target), rejection, h.owner, 404);
    const journal = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const stale = await harness(); copies.push(stale);
    await stale.json('/restore', { archive, journal, confirm: 'RESTORE' }, stale.owner, 409);
  } finally { await h.close(); for (const copy of copies) await copy.close(); }
});

test('Practitioner fallback binds the exact return once, preserves source provenance and refuses unsafe authority, erasure and restore paths', async () => {
  const h = await harness(), copies = [];
  try {
    const { prep, reviewer, outside } = await setup(h);
    await h.json('/deadlines/rules/us-1040/approve', {}, h.owner);
    const client = await h.json('/clients', { name: 'Synthetic Blotter taxpayer', entityType: 'individual', contacts: [{ name: 'Synthetic signer', email: people.preparerEmail, roles: ['primary'], authorized: true, signer: true, portal: true, requestConsent: true, emailConsent: true }] }, h.owner);
    const foreign = await h.json('/clients', { name: 'Synthetic other taxpayer', entityType: 'individual' }, h.owner);
    const annual = await template(h, 'Annual return', 'annual');
    const o = await obligation(h, client.id, 'us-1040', 'CA'), otherO = await obligation(h, foreign.id, 'us-1040', 'CA');
    const current = await start(h, client.id, annual, o, '2025-01-01'), prior = await start(h, client.id, annual, o, '2024-01-01'), other = await start(h, foreign.id, annual, otherO, '2025-01-01');
    const file = await fallbackFile(h, current), priorFile = await fallbackFile(h, prior), foreignFile = await fallbackFile(h, other);
    const identity = { jobId: current.id, clientId: client.id, form: '1040', jurisdiction: 'US', taxYear: 2025 };
    const body = { ...identity, stack: 'Lacerte', noStatus: true, noStatusDeclaration: 'This stack exposes no status for this specific return; the attached agency acknowledgment is the source.', fileId: file.id, submissionId: 'synthetic-blotter-21', acceptedOn: '2026-04-10' };
    const read = (job = current, actor = h.owner) => h.json(filingDoor(job), undefined, actor);
    assert.deepEqual((await read()).return, identity);
    assert.equal((await read()).source, null);
    await h.json(filingDoor(current), body, outside, 404);
    await h.json(filingDoor(current), body, '', 401);
    const key = await h.json('/keys', { label: 'synthetic-blotter-22' }, h.owner);
    await h.json(filingDoor(current), body, '', 401, { authorization: 'Bearer ' + key.key });
    for (const patch of [{ jobId: other.id }, { clientId: foreign.id }, { taxYear: 2024 }, { form: '1120' }, { jurisdiction: 'CA' }]) await h.json(filingDoor(current), { ...body, ...patch }, prep, 409);
    for (const fileId of [foreignFile.id, priorFile.id]) await h.json(filingDoor(current), { ...body, fileId }, prep, 404);
    await h.json(filingDoor(current), { ...body, noStatus: false }, prep, 400);
    assert.equal((await read()).source, null, 'Refusals consume no mapping or acknowledgment');
    assert.equal((await deadline(h, current.id)).filing_recorded_at, null);
    // Completing a real contact-bound signature and the entire job still provides no filing evidence.
    const { PDFDocument } = await import('pdf-lib');
    const pdf = await PDFDocument.create(); pdf.addPage([612, 792]);
    const signer = client.contacts[0];
    const draft = await h.json(`/jobs/${current.id}/signatures`, { title: 'Synthetic approval', formKind: 'general', requiresKba: false, mode: 'parallel', contactIds: [signer.id], fields: [{ type: 'signature', contactId: signer.id, page: 1, x: 40, y: 80, width: 240, height: 28, label: 'Signature' }], file: { name: 'synthetic-blotter-23.pdf', mime: 'application/pdf', contentBase64: Buffer.from(await pdf.save()).toString('base64') } }, prep);
    const sent = await h.json(`/signatures/${draft.id}/send`, { revision: draft.revision }, prep), token = new URL(sent.invitations[0].portalUrl).pathname.split('/').at(-1);
    const signing = await h.json(`/portal/${token}/signatures/${sent.id}`);
    await h.json(`/portal/${token}/signatures/${sent.id}/sign`, { revision: signing.revision, attempt: signing.attempt, consent: true, intent: true, consentVersion: signing.consentVersion, values: { [signing.fields[0].id]: signing.signerName } }, '', 200, { 'user-agent': 'synthetic-blotter-24' });
    assert.equal((await h.json(`/signatures/${sent.id}`, undefined, prep)).status, 'completed');
    await finishFallbackJob(h, current, prep, reviewer);
    assert.equal((await read()).source, null, 'Signature, checklist and sign-off never infer filing');
    assert.equal((await deadline(h, current.id)).filing_recorded_at, null);
    const [first, second] = await Promise.all([h.json(filingDoor(current), body, prep), h.json(filingDoor(current), body, prep)]);
    assert.deepEqual(first, second);
    assert.deepEqual(first.return, identity); assert.equal(first.status, 'accepted');
    assert.deepEqual([first.source.kind, first.source.stack, first.source.noStatusDeclaration, first.source.fileId, first.source.submissionId, first.source.acceptedOn, first.source.recordedBy, first.source.acknowledgmentRecordedBy], ['practitioner-recorded', body.stack, body.noStatusDeclaration, file.id, body.submissionId, body.acceptedOn, people.preparerEmail, people.preparerEmail]);
    assert.ok(first.source.fileSha256 && first.source.recordedAt && first.source.acknowledgmentRecordedAt && first.source.evidenceAvailable);
    const history = (await h.json(`/clients/${client.id}/history?kind=deadlines`, undefined, h.owner)).history;
    for (const action of ['deadline.filing_recorded', 'deadline.filing_source_recorded']) assert.equal(history.filter(event => event.action === action && event.object_id === current.id && event.actor === people.preparerEmail).length, 1);
    for (const patch of [{ stack: 'Drake' }, { noStatusDeclaration: 'Changed intent' }, { submissionId: 'synthetic-blotter-25' }, { acceptedOn: '2026-04-11' }]) await h.json(filingDoor(current), { ...body, ...patch }, prep, 409);
    assert.deepEqual(await read(), first, 'Changed intent leaves the accepted source untouched');
    const priorBody = { ...body, jobId: prior.id, taxYear: 2024, stack: 'Drake', fileId: priorFile.id, submissionId: 'synthetic-blotter-26', acceptedOn: '2025-04-10' };
    await filingStatusJourney(h, { client, body: priorBody, file: priorFile, bytes: 'synthetic-blotter-20 agency acceptance' });
    assert.equal((await read(prior)).source.stack, 'Drake');
    // Bind an existing native acknowledgment without writing a second one.
    await h.json(`/jobs/${other.id}/deadline/filing`, { fileId: foreignFile.id, submissionId: 'synthetic-blotter-27', acceptedOn: '2026-04-10' }, h.owner);
    await h.json(filingDoor(other), { ...body, clientId: foreign.id, jobId: other.id, fileId: foreignFile.id, submissionId: 'synthetic-blotter-27' }, h.owner);
    assert.equal((await read(other)).source.acknowledgmentRecordedBy, (await h.json('/state', undefined, h.owner)).actor.email);
    // Live document grants and member status govern both new writes and replay.
    await h.json('/access/people', { email: people.preparerEmail, clientIds: [client.id], readOnly: true }, h.owner);
    await h.json(filingDoor(current), body, prep, 403);
    assert.deepEqual(await read(), first);
    await h.json('/access/people', { email: people.preparerEmail, clientIds: [client.id], readOnly: false }, h.owner);
    await h.json(`/access/documents/${file.id}`, { classification: 'Tax acknowledgment', reason: 'Restricted acknowledgment', emails: [] }, h.owner);
    await h.json(filingDoor(current), body, prep, 404);
    await h.json(filingDoor(current), undefined, prep, 404);
    await h.json(`/access/documents/${file.id}`, { classification: 'Tax acknowledgment', reason: 'Reviewed', emails: [people.preparerEmail] }, h.owner);
    await h.json('/team', { email: people.preparerEmail, name: 'Preparer', role: 'preparer', active: false }, h.owner);
    await h.json(filingDoor(current), body, prep, 401);
    const archive = await (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const copy = await harness(); copies.push(copy);
    await copy.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, copy.owner);
    assert.deepEqual(await copy.json(filingDoor(current), undefined, copy.owner), first);
    assert.equal(await (await copy.request('/api/blotter/files/' + file.id, undefined, copy.owner)).text(), 'synthetic-blotter-20 agency acceptance');
    const hold = await h.json(`/clients/${client.id}/retention`, { scope: 'file', targetId: file.id, kind: 'hold', reason: 'Agency inquiry', owner: people.reviewerEmail, reviewDate: '2999-01-01' }, h.owner);
    await h.json(`/files/${file.id}/erase`, { confirm: file.name, reason: 'Refused under hold' }, h.owner, 409);
    assert.deepEqual(await read(), first);
    await h.json(`/retention/${hold.id}/release`, { reason: 'Inquiry resolved' }, h.owner);
    await h.json(`/files/${file.id}/erase`, { confirm: file.name, reason: 'Explicit file erasure' }, h.owner);
    assert.equal((await read()).status, 'acknowledgment unavailable');
    await h.json(filingDoor(current), body, h.owner, 404);
    assert.equal((await h.request('/api/blotter/files/' + file.id, undefined, h.owner)).status, 404);
    // Finish the other period before whole-client erasure; retained work keeps the source, under its native clock.
    await h.json('/team', { email: people.preparerEmail, name: 'Preparer', role: 'preparer', active: true }, h.owner);
    const freshPrep = await h.login(people.preparerEmail);
    await h.json('/access/people', { email: people.reviewerEmail, clientIds: [client.id], readOnly: false }, h.owner);
    await h.json(filingDoor(other), undefined, freshPrep, 404);
    await finishFallbackJob(h, prior, freshPrep, reviewer);
    await h.json(`/clients/${client.id}/lifecycle`, { lifecycle: 'archived', revision: (await h.json(`/clients/${client.id}/detail`, undefined, h.owner)).revision }, h.owner);
    const preview = await h.json(`/clients/${client.id}/erasure/preview`, undefined, h.owner);
    assert.deepEqual(preview.blockers, []); assert.equal(preview.retained.find(item => item.key === 'filing_sources').count, 2);
    const receipt = await h.json(`/clients/${client.id}/erasure`, { planHash: preview.planHash, confirm: client.name, reason: 'Synthetic client erasure' }, h.owner);
    assert.equal(receipt.retained.exceptions.find(item => item.key === 'filing_sources').count, 2);
    await h.json(filingDoor(prior), undefined, h.owner, 404); await h.json(filingDoor(prior), priorBody, h.owner, 404);
    const latest = await (await h.request('/api/blotter/backup', undefined, h.owner)).text(), stale = await harness(); copies.push(stale);
    await stale.json('/restore', { archive, journal: latest, confirm: 'RESTORE' }, stale.owner, 409);
    // Seed only historical clock metadata in the restored copy; expiry itself uses the public preview and approval doors.
    const triggers = (await copy.db.prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name='b_jobs_signed_off'").all()).results;
    for (const trigger of triggers) await copy.db.prepare(`DROP TRIGGER ${trigger.name}`).run();
    await copy.db.prepare("UPDATE b_jobs SET signed_off_at='2010-04-10T00:00:00Z',due_date='2010-04-10' WHERE id=?").bind(current.id).run();
    await copy.db.prepare("UPDATE b_job_deadlines SET filing_accepted_on='2010-04-10' WHERE job_id=?").bind(current.id).run();
    for (const trigger of triggers) await copy.db.prepare(trigger.sql).run();
    const expiryHold = await copy.json(`/clients/${client.id}/retention`, { scope: 'job', targetId: current.id, kind: 'hold', reason: 'Keep the source', owner: people.reviewerEmail, reviewDate: '2999-01-01' }, copy.owner);
    const held = await copy.json('/retention/ready', undefined, copy.owner); assert.ok(held.held.some(item => item.id === current.id));
    await copy.json('/retention/ready/confirm', { kind: 'job', id: current.id, reason: 'Still held' }, copy.owner, 409);
    await copy.json(`/retention/${expiryHold.id}/release`, { reason: 'Clock applies' }, copy.owner);
    const ready = await copy.json('/retention/ready', undefined, copy.owner); assert.ok(ready.ready.some(item => item.id === current.id));
    const expired = await copy.json('/retention/ready/confirm', { kind: 'job', id: current.id, reason: 'Retention ended' }, copy.owner);
    assert.ok(JSON.stringify(expired).includes('b_filing_status'));
    const expiredRead = await copy.json(filingDoor(current), undefined, copy.owner); assert.equal(expiredRead.source.noStatusDeclaration, null); assert.equal(expiredRead.source.evidenceAvailable, false);
    await copy.json(filingDoor(current), body, copy.owner, 404);
    const postExpiry = await (await copy.request('/api/blotter/backup', undefined, copy.owner)).text(), fenced = await harness(); copies.push(fenced);
    await fenced.json('/restore', { archive, journal: postExpiry, confirm: 'RESTORE' }, fenced.owner, 409);
  } finally { await h.close(); for (const copy of copies) await copy.close(); }
});
