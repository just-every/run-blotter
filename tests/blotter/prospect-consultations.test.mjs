import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { harness } from './harness.mjs';
import { b64, signedOff, team } from './erasure-fixture.mjs';

const archiveRows = (archive, table) => archive.trim().split('\n').map(JSON.parse)
  .flatMap(part => part.items ?? []).filter(item => item.table === table).map(item => item.row);

test('INTEGRATE-005 private consultation booking moves across DST without double-booking', async () => {
  const h = await harness();
  let browser, restored;
  try {
    const { prep, reviewer } = await team(h);
    const add = name => h.json('/prospects', {
      name, contactName: name, contactEmail: name.toLowerCase() + '@example.test', source: 'Website',
      services: ['Bookkeeping'], estimatedFeeCents: 0, ownerEmail: 'owner@example.test',
    }, h.owner);
    const prospects = await Promise.all([add('Juniper'), add('Cypress')]);
    const linkDoor = p => `/prospects/${p.id}/consultation-link`;
    const { timeZone } = await h.json('/firm/settings', undefined, h.owner);
    assert.equal(timeZone, 'America/New_York');
    const year = new Date().getUTCFullYear() + 1;
    const spring = Date.UTC(year, 2, 8 + (7 - new Date(Date.UTC(year, 2, 1)).getUTCDay()) % 7);
    const day = delta => new Date(spring + delta * 86_400_000).toISOString().slice(0, 10);
    const before = day(-2), after = day(1), slotDoor = '/calendar/consultation-slots';
    const slotInput = (date, time) => ({ start: date + 'T' + time, minutes: 30, timeZone });
    await h.json(slotDoor, slotInput(before, '20:30'), '', 401);
    await h.json(slotDoor, slotInput(before, '20:30'), prep, 403);
    await h.json(slotDoor, slotInput(day(0), '02:30'), reviewer, 400);
    await h.json(linkDoor(prospects[0]), {}, prep, 403);

    browser = await chromium.launch({ headless: true, executablePath: process.env.BLOTTER_CHROMIUM_PATH || process.env.BLOTTER_CHROMIUM,
      args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] });
    const staff = await browser.newContext({ ignoreHTTPSErrors: true });
    await staff.addCookies(h.owner.split('; ').map(part => {
      const at = part.indexOf('=');
      return { name: part.slice(0, at), value: part.slice(at + 1), url: h.origin };
    }));
    const page = await staff.newPage();
    await page.goto(h.origin + '/app');
    if (new URL(page.url()).pathname === '/setup') {
      await page.getByRole('checkbox').check();
      await page.getByRole('button', { name: 'Finish setup' }).click();
      await page.waitForURL('**/app');
    }
    const navigation = page.getByRole('navigation', { name: 'Workspace' });
    const openCalendar = async () => {
      await navigation.getByRole('button', { name: 'Jobs', exact: true }).click();
      await page.getByRole('button', { name: 'Show calendar' }).click();
    };
    await openCalendar();
    await page.getByText('Publish a consultation slot', { exact: true }).click();
    await page.getByLabel('Start (America/New_York)').fill(before + 'T20:30');
    await page.getByRole('button', { name: 'Publish slot' }).click();
    await expect(page.getByText(/Available consultation slot.*8:30 PM EST/)).toBeVisible();
    await h.json(slotDoor, slotInput(before, '20:45'), reviewer, 409);
    const newSlot = await h.json(slotDoor, slotInput(after, '20:30'), reviewer);
    const withdrawn = await h.json(slotDoor, slotInput(after, '22:00'), reviewer);
    await h.json(`${slotDoor}/${withdrawn.id}/withdraw`, {}, reviewer);
    const calendar = (cookie = reviewer, client = '') => h.json(`/calendar?from=${before}&to=${after}&client=${client}`, undefined, cookie);
    const oldSlot = (await calendar()).days.find(d => d.date === before).consultationAvailability[0];
    assert.equal(oldSlot.starts_at, day(-1) + 'T01:30:00.000Z');
    assert.equal(newSlot.starts_at, day(2) + 'T00:30:00.000Z');

    const openPipeline = () => navigation.getByRole('button', { name: 'Clients & templates', exact: true }).click();
    const prospectItem = p => page.getByText(p.name, { exact: true }).locator('..');
    await openPipeline();
    const firstItem = prospectItem(prospects[0]);
    await firstItem.getByText('Private consultation link').click();
    await firstItem.getByRole('button', { name: 'Create link' }).click();
    const field = firstItem.getByLabel('Booking link');
    await expect(field).toBeVisible();
    const firstPath = new URL(await field.inputValue()).pathname;
    const { path: secondPath } = await h.json(linkDoor(prospects[1]), {}, reviewer);
    const visitor = await browser.newContext({ ignoreHTTPSErrors: true });
    const get = path => visitor.request.get(h.origin + path);
    const post = (path, slot, revision = 0, origin = h.origin) => visitor.request.post(h.origin + path, {
      form: { slot, revision }, headers: { origin },
    });
    for (const path of [firstPath, secondPath]) {
      const form = await get(path), html = await form.text();
      assert.equal(form.status(), 200);
      assert.equal(form.headers()['cache-control'], 'no-store');
      assert.match(html, /Book consultation/);
      assert.doesNotMatch(html, /Juniper|Cypress|example\.test/);
      assert.ok(!html.includes(withdrawn.id));
    }
    assert.equal((await get('/consultation/unavailable')).status(), 404);
    assert.equal((await post(firstPath, oldSlot.id, 0, 'https://elsewhere.example')).status(), 403);
    const race = await Promise.all([firstPath, secondPath].map(path => post(path, oldSlot.id)));
    assert.deepEqual(race.map(r => r.status()).sort(), [200, 409]);
    const winnerIndex = race.findIndex(r => r.ok()), winner = prospects[winnerIndex], loser = prospects[1 - winnerIndex];
    const winnerPath = [firstPath, secondPath][winnerIndex], loserPath = [secondPath, firstPath][winnerIndex];
    const entries = view => view.days.flatMap(d => d.consultations.map(s => [d.date, s.prospect_id, s.id]));
    assert.deepEqual(entries(await calendar()), [[before, winner.id, oldSlot.id]]);
    assert.deepEqual(entries(await calendar(prep)), []);
    await h.json(`${slotDoor}/${oldSlot.id}/withdraw`, {}, reviewer, 409);

    const booking = await visitor.newPage();
    await booking.goto(h.origin + winnerPath);
    await expect(booking.getByText(/Your consultation is booked.*8:30 PM EST/)).toBeVisible();
    await booking.getByLabel('Consultation time').selectOption(newSlot.id);
    await booking.getByRole('button', { name: 'Move consultation' }).click();
    await expect(booking.getByRole('status')).toContainText('8:30 PM EDT');
    assert.equal((await post(winnerPath, newSlot.id, 1)).status(), 200, 'Retry leaves the same booking');
    assert.equal((await post(winnerPath, oldSlot.id)).status(), 409, 'A stale form cannot move the new booking');
    const movedCalendar = await calendar();
    assert.deepEqual(entries(movedCalendar), [[after, winner.id, newSlot.id]]);
    assert.deepEqual(movedCalendar.days.find(d => d.date === before).consultationAvailability.map(s => s.id), [oldSlot.id]);
    const pipeline = () => h.json('/pipeline', undefined, reviewer);
    const record = (await pipeline()).prospects.find(p => p.id === winner.id);
    assert.equal(record.stage, 'Consult booked');
    assert.equal(record.consultation.id, newSlot.id);
    assert.equal((await pipeline()).prospects.find(p => p.id === loser.id).consultation, null);
    await openCalendar();
    await page.getByLabel('From', { exact: true }).fill(before);
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    await expect(page.getByText('Consultation · ' + winner.name, { exact: true })).toBeVisible();
    await openPipeline();
    await expect(prospectItem(winner).getByText(/Consultation · .*8:30 PM EDT/)).toBeVisible();

    const { path: replacement } = await h.json(linkDoor(loser), {}, reviewer);
    assert.equal((await get(loserPath)).status(), 404);
    assert.equal((await post(replacement, oldSlot.id)).status(), 200, 'A different prospect can book the freed time');
    await h.json(linkDoor(loser) + '/revoke', {}, reviewer);
    assert.equal((await get(replacement)).status(), 404);
    const { path: liveLink } = await h.json(linkDoor(loser), {}, reviewer);
    const backup = async () => (await h.request('/api/blotter/backup', undefined, h.owner)).text();
    const snapshot = await backup();
    assert.equal(archiveRows(snapshot, 'b_prospect_consultations').length, 2);
    assert.equal(archiveRows(snapshot, 'b_prospect_consultation_links').length, 0);
    assert.ok(!snapshot.includes(liveLink));
    const actions = (await h.json('/team', undefined, h.owner)).audit.filter(a => a.object_id === winner.id && /^consultation\.(booked|moved)$/.test(a.action));
    assert.deepEqual(actions.map(a => [a.action, a.actor]).sort(), [
      ['consultation.booked', 'prospect consultation link'], ['consultation.moved', 'prospect consultation link'],
    ]);

    const template = await h.json('/templates', { name: 'Consultation onboarding', recurrence: 'annual', steps: 'Collect records', requests: 'Bank statement\nPayroll' }, h.owner);
    const win = () => h.json(`/prospects/${winner.id}/win`, {
      templateId: template.id, preparerEmail: 'prep@example.test', reviewerEmail: 'reviewer@example.test',
      periodStart: before, dueDate: after, dueNote: 'Agreed onboarding',
    }, h.owner);
    const won = await win(), again = await win();
    assert.deepEqual([again.clientId, again.jobId, again.repeated], [won.clientId, won.jobId, true]);
    assert.deepEqual(entries(await calendar(reviewer, won.clientId)), [[after, winner.id, newSlot.id]]);
    assert.equal((await get(winnerPath)).status(), 404);
    await signedOff(h, { prep, reviewer }, { id: won.jobId }, { name: 'bank.txt', mime: 'text/plain', contentBase64: b64('Bank statement') });
    const duplicate = await h.json('/clients', {
      name: winner.name, contactName: winner.name, contactEmail: winner.name.toLowerCase() + '@example.test',
    }, h.owner);
    const source = `/clients/${won.clientId}`;
    const hold = await h.json(source + '/retention', { scope: 'class', class: 'prospect', kind: 'hold', reason: 'Consultation follow-up',
      owner: 'reviewer@example.test', reviewDate: after }, h.owner);
    const comparison = await h.json(`/clients/compare?a=${duplicate.id}&b=${won.clientId}`, undefined, h.owner);
    const keep = Object.fromEntries(comparison.fields.filter(f => !f.same && f.key !== 'source').map(f => [f.key, 'survivor']));
    const merge = () => h.json('/clients/merge', { survivor: duplicate.id, merged: won.clientId, keep }, h.owner);
    const merged = await merge();
    assert.deepEqual(entries(await calendar(reviewer, duplicate.id)), [[after, winner.id, newSlot.id]]);
    assert.deepEqual(entries(await calendar(reviewer, won.clientId)), []);
    await h.json(`/clients/merges/${merged.id}/undo`, {}, h.owner);
    assert.deepEqual(entries(await calendar(reviewer, duplicate.id)), []);
    assert.deepEqual(entries(await calendar(reviewer, won.clientId)), [[after, winner.id, newSlot.id]]);
    await merge();

    const scope = clientId => h.json('/access/people', { email: 'reviewer@example.test', clientIds: [clientId], readOnly: false }, h.owner);
    const unrelated = await h.json('/clients', { name: 'Unrelated practice client' }, h.owner);
    await scope(unrelated.id);
    assert.deepEqual(entries(await calendar()), []);
    await h.json('/pipeline', undefined, reviewer, 403);
    await h.json(linkDoor(loser), {}, reviewer, 403);
    await h.json(slotDoor, slotInput(after, '22:00'), reviewer, 403);
    await scope(duplicate.id);
    assert.deepEqual(entries(await calendar()), [[after, winner.id, newSlot.id]]);

    const client = `/clients/${duplicate.id}`, detail = await h.json(client + '/detail', undefined, h.owner);
    await h.json(client + '/lifecycle', { lifecycle: 'archived', revision: detail.revision }, h.owner);
    const erasePreview = () => h.json(client + '/erasure/preview', undefined, h.owner);
    const held = await erasePreview();
    assert.ok(!held.erase.some(s => s.table === 'b_prospect_consultations'));
    assert.ok(held.held.some(s => s.table === 'b_prospect_consultations' && s.count === 1));
    assert.ok(held.holds.some(mark => mark.id === hold.id));
    await h.json(`/retention/${hold.id}/release`, { reason: 'Follow-up complete' }, h.owner);
    const stale = await backup(), preview = await erasePreview();
    assert.ok(preview.erase.some(s => s.table === 'b_prospect_consultations' && s.count === 1));
    const receipt = await h.json(client + '/erasure', { planHash: preview.planHash, confirm: winner.name, reason: 'Client asked' }, h.owner);
    assert.ok(receipt.steps.some(s => s.table === 'b_prospect_consultations' && s.count === 1));
    assert.deepEqual(entries(await calendar(h.owner, duplicate.id)), []);
    assert.equal((await h.json('/pipeline', undefined, h.owner)).prospects.find(p => p.id === winner.id).name, 'Erased prospect');
    const journal = await backup();

    restored = await harness();
    assert.equal((await restored.request(liveLink)).status, 404, 'Another installation cannot open the source link');
    assert.deepEqual(entries(await restored.json(`/calendar?from=${before}&to=${after}`, undefined, restored.owner)), []);
    await restored.json('/restore', { archive: stale, journal, confirm: 'RESTORE' }, restored.owner, 409);
    await restored.json('/restore', { archive: journal, confirm: 'RESTORE', acknowledge: 'erasure history unverified: supply your latest erasure journal' }, restored.owner);
    assert.equal((await restored.request(liveLink)).status, 404, 'A live source link has no authority after restore');
    assert.deepEqual(entries(await restored.json(`/calendar?from=${before}&to=${after}`, undefined, restored.owner)), [[before, loser.id, oldSlot.id]]);
    const copied = await (await restored.request('/api/blotter/backup', undefined, restored.owner)).text();
    for (const table of ['b_consultation_slots', 'b_prospect_consultations', 'b_prospect_consultation_links']) {
      assert.deepEqual(archiveRows(copied, table), archiveRows(journal, table), table);
    }
    const firm = await restored.json('/firm/settings', undefined, restored.owner);
    await restored.json('/firm/settings', {
      ...firm, name: 'Restored firm', ein: '123456789', address: '1 Main Street', city: 'New York', state: 'NY', zip: '10001', timeZone: 'UTC',
    }, restored.owner);
    const changedZone = await restored.json(`/calendar?from=${before}&to=${after}`, undefined, restored.owner);
    assert.deepEqual(entries(changedZone), [[day(-1), loser.id, oldSlot.id]]);
    const [appointment] = changedZone.days.find(d => d.date === day(-1)).consultations;
    assert.deepEqual([appointment.time_zone, appointment.calendar_time_zone], ['America/New_York', 'UTC']);
  } finally {
    await browser?.close();
    await restored?.close();
    await h.close();
  }
});
