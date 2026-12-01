import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './harness.mjs';
import { enroll, team } from './erasure-fixture.mjs';
import { rebalanceJourney, rescueContextJourney } from './rescue-context-ui.mjs';

const address = name => [name, 'example.test'].join('@');
const people = { preparerEmail: address('prep'), reviewerEmail: address('reviewer') };
const week = '2026-10-12';
const archiveRows = archive => archive.trim().split('\n').flatMap(line => JSON.parse(line).items ?? []);
const sourceTables = new Set(['b_clients', 'b_jobs', 'b_job_steps', 'b_requests', 'b_job_deadlines', 'b_client_obligations', 'b_deadline_rules', 'b_capacity', 'b_capacity_blocks', 'b_files', 'b_portal_items', 'b_time', 'b_invoices', 'b_provider_payments', 'b_proposals']);
const sources = archive => archiveRows(archive).filter(item => sourceTables.has(item.table));
const backup = async h => (await h.request('/api/blotter/backup', undefined, h.owner)).text();

// One multi-client sanity journey through HTTP, the built screen and portable archives.
test('Principal inspects live source-linked deadline risks without execution, with current authority and erasure fencing', async () => {
  const h = await harness(), copies = [];
  try {
    const staff = await team(h);
    const clients = [
      await h.json('/clients', { name: 'Synthetic Blotter 501', entityType: 'individual' }, h.owner),
      await h.json('/clients', { name: 'Synthetic Blotter 502', entityType: 'business' }, h.owner),
    ];
    const excluded = await h.json('/clients', { name: 'Synthetic Blotter 503', entityType: 'individual' }, h.owner);
    for (const rule of ['us-1040', 'us-1065']) await h.json(`/deadlines/rules/${rule}/approve`, {}, h.owner);
    const prerequisite = await h.json('/templates', { name: 'Prior books', recurrence: 'annual', steps: 'Finish books', requests: 'Source records' }, h.owner);
    const template = await h.json('/templates', { name: 'Return risk', recurrence: 'annual', requests: 'Source records', tasks: [
      { label: 'Prepare records', assignee: 'preparer', estimateMinutes: 120, dueFrom: 'due', dueDays: -1 },
      { label: 'Review documents', assignee: 'reviewer', after: [1], afterDocuments: [1], afterJob: { templateId: prerequisite.id, gate: 'signed_off' }, dueFrom: 'due', dueDays: 0 },
    ] }, h.owner);
    const jobs = [], obligations = [], previous = [];
    for (const [n, client] of clients.entries()) {
      const obligation = await h.json(`/clients/${client.id}/obligations`, { ruleKey: n ? 'us-1065' : 'us-1040', state: 'CA', internalDays: 5 }, h.owner);
      obligations.push(obligation.id);
      previous.push(await h.json('/jobs', { clientId: client.id, templateId: prerequisite.id, periodStart: '2025-01-01', dueDate: '2026-12-31', dueNote: 'Recorded prior-work target', ...people }, h.owner));
      jobs.push(await h.json('/jobs', { clientId: client.id, templateId: template.id, obligationId: obligation.id, periodStart: '2025-01-01', ...people }, h.owner));
    }
    await h.json(`/jobs/${jobs[0].id}/deadline/extension`, {}, h.owner);
    await h.json(`/jobs/${jobs[1].id}/deadline/override`, { date: '2026-10-16', reason: 'Recorded working target; statutory source remains unchanged' }, h.owner);
    await h.json('/capacity/people', { email: people.preparerEmail, weeklyMinutes: 600, skills: ['1040'] }, h.owner);
    const leave = await h.json('/capacity/blocks', { email: people.preparerEmail, kind: 'leave', startsOn: week, endsOn: '2026-10-16', label: 'Recorded absence' }, h.owner);
    const door = ids => '/rescue-context?' + new URLSearchParams({ week, clients: ids.join(',') });
    const selectedDoor = door(clients.map(c => c.id));
    const rebalanceSelection = { week, clients: clients.map(c => c.id).join(','), person: people.preparerEmail };
    const rebalanceDoor = '/rescue-context/rebalance?' + new URLSearchParams(rebalanceSelection);
    const read = (who = h.owner, expected = 200, extra = {}) => h.json(selectedDoor, undefined, who, expected, extra);
    await h.json('/rescue-context?week=' + week, undefined, h.owner, 400);
    await h.json('/rescue-context?' + new URLSearchParams({ week: '2026-10-13', clients: clients[0].id }), undefined, h.owner, 400);
    await h.json(door(Array.from({ length: 11 }, (_, n) => 'synthetic-blotter-' + n)), undefined, h.owner, 400);
    const before = await backup(h), mails = h.mails.length, ai = h.aiCalls.length;
    const view = await read();
    assert.deepEqual(view.clientIds, clients.map(c => c.id).sort());
    assert.equal(view.jobs.length, 2); assert.ok(!JSON.stringify(view).includes(excluded.id));
    const first = view.jobs.find(j => j.id === jobs[0].id), second = view.jobs.find(j => j.id === jobs[1].id);
    assert.deepEqual([first.dates.working, first.dates.statutory, first.dates.original, first.dates.extension.due, first.dates.extension.applies, first.dates.internal],
      ['2026-10-15', '2026-04-15', '2026-04-15', '2026-10-15', true, '2026-10-09']);
    assert.deepEqual([second.dates.working, second.dates.statutory, second.dates.original, second.dates.override, second.dates.extension.applies],
      ['2026-10-16', '2026-03-15', '2026-03-16', '2026-10-16', false]);
    assert.match(second.dates.shiftNote, /Sunday/);
    for (const [n, j] of [first, second].entries()) {
      const detail = await h.json('/jobs/' + j.id, undefined, h.owner);
      assert.equal(j.obligation.id, obligations[n]); assert.equal(j.obligation.ruleVersion, detail.deadline.rule_version);
      assert.equal(j.obligation.sourceUrl, detail.deadline.source_url); assert.equal(j.obligation.sourceTitle, detail.deadline.source_title);
      const raw = await h.request('/api/blotter' + j.obligation.href.replace('/api/blotter', ''), undefined, h.owner);
      assert.equal(raw.status, 200); assert.ok((await raw.json()).obligations.some(o => o.id === obligations[n] && o.rule.version === j.obligation.ruleVersion));
      assert.equal((await h.request(j.obligation.ruleHref, undefined, h.owner)).status, 200);
      assert.ok(j.risks.some(r => r.code === 'document' && r.requestId === detail.requests[0].id && r.requestHref === j.href));
      assert.ok(j.risks.some(r => r.code === 'dependency' && r.taskOrdinal === 2 && r.prerequisiteJobId === previous[n].id));
      assert.ok(j.risks.some(r => r.code === 'dependency' && /Waiting for task 1/.test(r.reason)));
      assert.ok(j.risks.some(r => r.code === 'dependency' && /Source records/.test(r.reason)));
      assert.ok(j.risks.some(r => r.code === 'leave' && r.blockId === leave.id && r.person === people.preparerEmail));
      assert.ok(j.risks.some(r => r.code === 'over_capacity')); assert.ok(j.risks.some(r => r.code === 'estimate'));
      assert.ok(j.risks.every(r => r.obligationId === obligations[n] && r.ruleVersion === j.obligation.ruleVersion));
      assert.deepEqual(j.tasks[1].dependencies.requests.map(r => [r.id, r.ordinal, r.href]), [[detail.requests[0].id, 1, j.href]]);
      assert.equal(j.tasks[1].dependencies.job.href, '/api/blotter/jobs/' + previous[n].id);
    }
    const p = view.people.find(p => p.email === people.preparerEmail);
    assert.deepEqual([p.weeklyMinutes, p.availableMinutes, p.leaveMinutes, p.demandMinutes, p.skills], [600, 0, 600, 240, ['1040']]);
    assert.match(view.coverage.ledger, /Unavailable/); assert.match(view.coverage.estimates, /unknown demand/); assert.match(view.coverage.plan, /covers preparation capacity only/);
    assert.ok(second.risks.some(r => r.code === 'skills_unknown')); assert.ok(second.risks.some(r => r.code === 'capacity_default'));
    assert.deepEqual(sources(await backup(h)), sources(before)); assert.equal(h.mails.length, mails); assert.equal(h.aiCalls.length, ai);
    const audit = archiveRows(await backup(h)).filter(r => r.table === 'b_audit' && r.row.action === 'rescue.context_inspected');
    assert.ok(audit.length); assert.equal(audit.at(-1).row.actor, address('owner'));
    assert.deepEqual(JSON.parse(audit.at(-1).row.detail).clientIds, view.clientIds);
    assert.ok(!audit.at(-1).row.detail.includes('Source records'), 'Read attribution stores identifiers, not copied source payload');
    console.log('PROBE RESCUE-001 sources: selected two-client HTTP week -> exact obligation versions, distinct dates, request and dependency links, leave and demand risks; no product effects');
    await rescueContextJourney(h, clients, week);
    console.log('PROBE RESCUE-001 screen: built Capacity screen -> explicit selection, source links, risk and unknown labels, keyboard inspection; 1440 and 390 proof captured when requested');

    // Every read reflects current capacity, estimates and document state.
    await h.json('/capacity/blocks/' + leave.id + '/delete', {}, h.owner);
    await h.json('/capacity/people', { email: people.preparerEmail, weeklyMinutes: 1200, skills: ['1040', '1065'] }, h.owner);
    await h.json(`/jobs/${jobs[0].id}/estimates`, { ordinal: 1, minutes: 60 }, h.owner);
    await h.json(`/jobs/${jobs[0].id}/estimates`, { ordinal: 2, minutes: 30 }, h.owner);
    await h.json(`/jobs/${jobs[0].id}/estimates`, { review: true, minutes: 45 }, h.owner);
    const request = (await h.json('/jobs/' + jobs[0].id, undefined, h.owner)).requests[0];
    const file = await h.json(`/requests/${request.id}/files`, { name: 'synthetic-blotter-501.txt', mime: 'text/plain', contentBase64: Buffer.from('synthetic-blotter-501 source bytes').toString('base64') }, h.owner);
    let changed = (await read()).jobs.find(j => j.id === jobs[0].id);
    assert.equal(changed.requests[0].state, 'collected'); assert.match(changed.risks.find(r => r.code === 'document').reason, /human acceptance/);
    await h.json(`/requests/${request.id}/decide`, { decision: 'accept' }, h.owner);
    changed = (await read()).jobs.find(j => j.id === jobs[0].id);
    assert.equal(changed.requests.length, 0); assert.ok(!changed.risks.some(r => ['document', 'leave', 'over_capacity', 'estimate'].includes(r.code)));
    assert.equal(changed.tasks[0].estimateMinutes, 60); assert.ok(!changed.tasks[1].blockers.some(b => /Source records/.test(b)));
    const current = await read(), capacity = current.people.find(p => p.email === people.preparerEmail);
    assert.deepEqual([capacity.weeklyMinutes, capacity.availableMinutes, capacity.demandMinutes, capacity.skills], [1200, 1200, 180, ['1040', '1065']]);
    console.log('PROBE RESCUE-001 freshness: capacity, estimate, upload and acceptance HTTP changes -> next read reflects current facts without resolving task or job prerequisites');

    // No existing agent or integration capability can enter this person-only door.
    await read(staff.prep, 403); await read(staff.reviewer, 403);
    const key = await h.json('/keys', { label: 'synthetic-blotter-501' }, h.owner);
    await read('', 401, { authorization: 'Bearer ' + key.key });
    await h.json(rebalanceDoor, undefined, '', 401, { authorization: 'Bearer ' + key.key });
    await h.json('/agent/rescue-context?' + new URLSearchParams({ week, clients: clients[0].id }), undefined, '', 404, { authorization: 'Bearer ' + key.key });
    const factors = await enroll(h, h.owner);
    const integration = await h.json('/integration-keys', { label: 'synthetic-blotter-502', reason: 'Read native metadata', clientIds: [clients[0].id], actions: ['work:read'] }, h.owner);
    await read('', 401, { authorization: 'Bearer ' + integration.key });
    await h.json(`/keys/${key.id}/revoke`, {}, h.owner); await read('', 401, { authorization: 'Bearer ' + key.key });
    const fresh = await h.login(address('owner'));
    assert.equal((await read(fresh, 403)).mfa, 'verify');
    assert.equal((await h.json(rebalanceDoor, undefined, fresh, 403)).mfa, 'verify');
    assert.equal((await h.json('/rescue-context/rebalance/approve', rebalanceSelection, fresh, 403)).mfa, 'verify');
    await h.json('/mfa/verify', { recoveryCode: factors.recovery[0] }, fresh); await read(fresh);
    await h.send('/auth/signout', {}, fresh); await read(fresh, 401);
    await h.json('/team', { email: people.reviewerEmail, name: 'Departed reviewer', role: 'reviewer', active: false }, h.owner); await read(staff.reviewer, 401);
    console.log('PROBE RESCUE-001 authority: staff, agent and integration bearers, unconfirmed factor, signed-out and deactivated sessions -> refused; confirmed principal -> served');

    const lifecycle = async value => h.json(`/clients/${clients[1].id}/lifecycle`, { lifecycle: value, revision: (await h.json(`/clients/${clients[1].id}/detail`, undefined, h.owner)).revision }, h.owner);
    await lifecycle('archived'); await read(h.owner, 404); await h.json(rebalanceDoor, undefined, h.owner, 404);
    await lifecycle('active'); await read();
    const archive = await backup(h), restored = await harness(); copies.push(restored);
    await restored.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    const restoredView = await restored.json(selectedDoor, undefined, restored.owner);
    assert.deepEqual(restoredView, await read()); assert.deepEqual(sources(await backup(restored)), sources(archive));
    console.log('PROBE RESCUE-001 portability: HTTP backup and fresh restore -> exact native source rows and live context equality; no persisted aggregate or authority created');
    const rebalance = await h.json(rebalanceDoor, undefined, h.owner);
    await h.json(`/files/${file.id}/erase`, { confirm: 'synthetic-blotter-501.txt', reason: 'Source removed at client request' }, h.owner);
    await read(h.owner, 409);
    assert.match((await h.json(rebalanceDoor, undefined, h.owner, 409)).error, /erased document sources/);
    assert.match((await h.json('/rescue-context/rebalance/approve', { ...rebalanceSelection, fingerprint: rebalance.fingerprint }, h.owner, 409)).error, /erased document sources/);
    const latest = await backup(h), stale = await harness(); copies.push(stale);
    await stale.json('/restore', { archive, journal: latest, confirm: 'RESTORE' }, stale.owner, 409);
    console.log('PROBE RESCUE-001 erasure: archived client and erased document source -> refused; older archive with newer erasure journal -> stale restore refused');
  } finally { for (const copy of copies) await copy.close(); await h.close(); }
});

test('Principal rebalances two jobs, rejects an overloaded alternative and stale preview, and approves preparation moves once', async () => {
  const h = await harness();
  let restored;
  try {
    const staff = await team(h);
    const prep = people.preparerEmail, reviewer = people.reviewerEmail;
    const marcus = address('marcus'), lauren = address('lauren'), away = address('away');
    for (const [email, name] of [[marcus, 'Marcus Bell'], [lauren, 'Lauren Hughes'], [away, 'Away Preparer']]) {
      await h.json('/team', { email, name, role: 'preparer' }, h.owner);
      await h.json('/capacity/people', { email, weeklyMinutes: 2400, skills: ['1040'] }, h.owner);
    }
    await h.json('/capacity/people', { email: reviewer, weeklyMinutes: 2400, skills: ['1040'] }, h.owner);
    await h.json('/capacity/blocks', { email: away, kind: 'leave', startsOn: '2026-10-14', endsOn: '2026-10-16', label: 'Out for the filing deadline' }, h.owner);
    const clients = [];
    for (const name of ['Synthetic Delgado', 'Synthetic Brooks', 'Unselected commitments']) {
      clients.push(await h.json('/clients', { name, entityType: 'individual' }, h.owner));
    }
    const [delgado, brooks, other] = clients;
    const returns = await h.json('/templates', { name: '1040', recurrence: 'annual', requests: 'Tax documents', tasks: [
      { label: 'Prepare return', assignee: 'preparer', dueFrom: 'due', dueDays: -1, estimateMinutes: 210 },
      { label: 'Named follow-up', assignee: prep, estimateMinutes: 30 },
    ] }, h.owner);
    const backlog = await h.json('/templates', { name: 'Weekly commitment', recurrence: 'monthly', requests: 'Source records', tasks: [
      { label: 'Booked preparation', assignee: 'preparer', estimateMinutes: 2040 },
    ] }, h.owner);
    const periodStart = '2025-01-01';
    const start = async (client, template, preparerEmail, details) => {
      const j = await h.json('/jobs', { clientId: client.id, templateId: template.id, periodStart,
        preparerEmail, reviewerEmail: reviewer, ...details }, h.owner);
      await h.json(`/jobs/${j.id}/estimates`, { review: true, minutes: 30 }, h.owner);
      return j;
    };
    await h.json('/deadlines/rules/us-1040/approve', {}, h.owner);
    const obligation = await h.json(`/clients/${delgado.id}/obligations`, { ruleKey: 'us-1040', state: 'CA', internalDays: 0 }, h.owner);
    const first = await start(delgado, returns, prep, { obligationId: obligation.id });
    await h.json(`/jobs/${first.id}/deadline/extension`, {}, h.owner);
    const second = await start(brooks, returns, prep, { dueDate: '2026-10-16', dueNote: 'Practitioner target' });
    const estimate = (j, minutes) => h.json(`/jobs/${j.id}/estimates`, { ordinal: 1, minutes }, h.owner);
    await estimate(second, 150);
    const booked = [];
    for (const [preparerEmail, minutes, period] of [[prep, 2340, '01'], [marcus, 2040, '02'], [lauren, 2280, '03']]) {
      const j = await start(other, backlog, preparerEmail, {
        periodStart: `2026-${period}-01`, dueDate: '2026-10-16', dueNote: 'Practitioner target',
      });
      await estimate(j, minutes);
      booked.push(j);
    }

    const selection = { week, clients: [delgado.id, brooks.id].join(','), person: prep };
    const previewDoor = '/rescue-context/rebalance?' + new URLSearchParams(selection);
    const approveDoor = '/rescue-context/rebalance/approve';
    const preview = () => h.json(previewDoor, undefined, h.owner);
    const detail = j => h.json('/jobs/' + j.id, undefined, h.owner);
    const before = await Promise.all([first, second].map(detail));
    const plan = await preview();
    const request = { ...selection, fingerprint: plan.fingerprint };
    const loads = plan => plan.workloads.map(p => [p.email, p.demandBefore, p.demandAfter, p.availableMinutes]);
    assert.deepEqual(plan.recommended.lines.map(l => [l.jobId, l.minutes, l.to.preparer, l.to.reviewer, l.to.dueDate]), [
      [first.id, 210, marcus, reviewer, '2026-10-15'], [second.id, 150, marcus, reviewer, '2026-10-16'],
    ]);
    assert.deepEqual(loads(plan.recommended), [[prep, 2760, 2400, 2400], [marcus, 2040, 2400, 2400]]);
    assert.deepEqual(loads(plan.alternative), [[prep, 2760, 2400, 2400], [lauren, 2280, 2640, 2400]]);
    assert.ok(!JSON.stringify(plan).includes(other.id));
    assert.deepEqual(await h.json('/coverage', undefined, h.owner), []);
    await h.json(previewDoor, undefined, staff.reviewer, 403);
    await h.json(approveDoor, request, staff.reviewer, 403);
    await h.json(approveDoor, request, '', 401);

    // Competing work outside the preview selection changes the recipient's fit.
    await estimate(booked[1], 2100);
    assert.match((await h.json(approveDoor, request, h.owner, 409)).error, /Preview it again/);
    assert.deepEqual(await Promise.all([first, second].map(detail)), before);
    assert.deepEqual(await h.json('/coverage', undefined, h.owner), []);
    assert.equal((await preview()).recommended.lines.length, 1);
    await estimate(booked[1], 2040);

    // The earlier job has an overloaded alternative even though leave excludes that person from the later move.
    const laurenLeave = await h.json('/capacity/blocks', { email: lauren, kind: 'leave', startsOn: '2026-10-16', label: 'Friday leave' }, h.owner);
    const partialAlternative = await preview();
    assert.equal(partialAlternative.recommended.lines.length, 2);
    assert.deepEqual(partialAlternative.alternative.lines.map(l => [l.jobId, l.to.preparer]), [[first.id, lauren]]);
    assert.deepEqual(loads(partialAlternative.alternative), [[prep, 2760, 2550, 2400], [lauren, 2280, 2490, 1920]]);
    await h.json(`/capacity/blocks/${laurenLeave.id}/delete`, {}, h.owner);

    // Approve through the built screen and refuse replay through the HTTP door.
    const fresh = await preview();
    await rebalanceJourney(h, [delgado, brooks], week);
    await h.json(approveDoor, { ...selection, fingerprint: fresh.fingerprint }, h.owner, 409);
    const after = await Promise.all([first, second].map(detail));
    for (const [n, current] of after.entries()) {
      assert.equal(current.job.preparer_email, marcus);
      assert.equal(current.steps[0].owner, marcus);
      assert.equal(current.steps[1].owner, prep);
      for (const field of ['reviewer_email', 'due_date', 'due_note', 'status']) assert.equal(current.job[field], before[n].job[field]);
      assert.deepEqual(current.deadline, before[n].deadline);
    }
    assert.deepEqual((await Promise.all(booked.map(detail))).map(j => j.job.preparer_email), [prep, marcus, lauren]);
    const actual = (await h.json('/capacity?week=' + week, undefined, h.owner)).people;
    assert.deepEqual([prep, marcus, lauren].map(email => actual.find(p => p.email === email).demandMinutes), [2400, 2400, 2280]);
    const coverage = await h.json('/coverage', undefined, h.owner);
    assert.equal(coverage.length, 1);
    assert.equal(coverage[0].approved_by, address('owner'));
    assert.deepEqual(coverage[0].lines.map(l => l.jobId), [first.id, second.id]);
    assert.ok(!JSON.stringify(coverage).includes('Synthetic Delgado'));
    const archive = await backup(h);
    const effects = archiveRows(archive);
    assert.equal(effects.filter(r => r.table === 'b_audit' && r.row.action === 'job.reassigned' && r.row.actor === address('owner')).length, 2);
    assert.equal(effects.filter(r => r.table === 'b_notifications' && r.row.kind === 'coverage' && r.row.to_email === marcus).length, 2);
    restored = await harness();
    await restored.json(previewDoor, undefined, restored.owner, 404);
    await restored.json(approveDoor, { ...selection, fingerprint: fresh.fingerprint }, restored.owner, 404);
    await restored.json('/restore', { archive, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    assert.deepEqual(await restored.json('/coverage', undefined, restored.owner), coverage);
    const moved = new Set([first.id, second.id]), planId = coverage[0].id;
    const evidence = rows => rows.filter(({ table, row }) =>
      (table === 'b_jobs' && moved.has(row.id)) ||
      (['b_job_steps', 'b_job_deadlines', 'b_notifications'].includes(table) && moved.has(row.job_id)) ||
      (table === 'b_coverage_plans' && row.id === planId) ||
      (table === 'b_audit' && (moved.has(row.object_id) || row.object_id === planId)));
    assert.deepEqual(evidence(archiveRows(await backup(restored))), evidence(effects));
    await restored.json(approveDoor, { ...selection, fingerprint: fresh.fingerprint }, restored.owner, 409);

    // Scoped reviewers cannot use the shared history door to enumerate other clients' moves.
    await h.json('/access/people', { email: reviewer, readOnly: false, clientIds: [other.id] }, h.owner);
    await h.json('/coverage', undefined, staff.reviewer, 403);
  } finally {
    if (restored) await restored.close();
    await h.close();
  }
});
