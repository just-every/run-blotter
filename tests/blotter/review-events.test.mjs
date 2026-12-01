import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs';
import { automationFixture } from './automation-fixture.mjs';
import { team, tokenOf } from './erasure-fixture.mjs';
import { harness } from './harness.mjs';

const ownerEmail = 'owner@example.test', reviewerEmail = 'reviewer@example.test';
const tool = 'blotter.events.list';

async function connectReviewer(h, signer) {
  const iat = seconds(), business = 'review-practice', person = { sub: 'reviewer', email: reviewerEmail };
  const settings = await signJws(signer.privateKey, signer.kid, 'rer-business-settings+jwt', {
    v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, business, email: ownerEmail, owner_id: 'principal',
    jti: crypto.randomUUID(), iat, exp: iat + 300, rev: 1, values: {}, logo: null,
    team: [{ id: person.sub, email: reviewerEmail, name: 'Review sponsor', role: 'admin', invite: 1 }],
  });
  assert.equal((await h.send('/api/rer/business-settings', { settings })).status, 200);
  const context = { signer, origin: h.origin, business, person, consent: crypto.randomUUID(), agentId: 'review-reader',
    surface: { specialist: 'practice coordinator', tools: [] }, seq: 0, revision: 0 };
  const { policy } = await policyEnvelope(context, autonomousPolicy());
  assert.equal((await h.send('/api/rer/agent-policy', { policy })).status, 200);
  return context;
}

function requestEvents(h, bearer, args) {
  const version = '2026-07-28';
  return h.send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: tool, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': version } },
  }, '', { Authorization: 'Bearer ' + bearer, Accept: 'application/json', 'MCP-Protocol-Version': version,
    'Mcp-Method': 'tools/call', 'Mcp-Name': tool });
}

async function eventReader(h, context, scope) {
  const bearer = await accessToken(context, { scope });
  return async (args = {}) => {
    const response = await requestEvents(h, bearer, args);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.ok(Array.isArray(body.result?.structuredContent?.events), 'The MCP tool returned a page of events');
    return body.result.structuredContent;
  };
}

async function reviewHarness() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const signer = { kid: 'review-test', privateKey: pair.privateKey, installationId: 'blotter-test', issuer: 'https://business.example.test' };
  const h = await harness({ bindings: { RER_OWNER_CLAIM_ISSUER: signer.issuer, RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [signer.kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) }) } });
  return { h, signer };
}

test('BASE-AGENT-010 / review feed replays committed transitions in order and checks current client access', async () => {
  const { h, signer } = await reviewHarness();
  try {
    const { prep, reviewer } = await team(h);
    const template = await h.json('/templates', { name: 'Monthly close', recurrence: 'monthly', steps: 'Reconcile', requests: 'Statement' }, h.owner);
    const partnerType = await h.json('/work-types', { name: 'Partner review', templateId: template.id, roles: ['partner'] }, h.owner);
    async function submitClient(name, extra = {}) {
      const client = await h.json('/clients', { name }, h.owner);
      const job = await h.json('/jobs', { clientId: client.id, templateId: template.id, periodStart: '2026-09-01',
        dueDate: '2026-10-15', dueNote: 'Practice schedule', preparerEmail: 'prep@example.test', reviewerEmail, ...extra }, h.owner);
      const path = '/jobs/' + job.id;
      const detail = await h.json(path, undefined, prep);
      const request = '/requests/' + detail.requests[0].id;
      await h.json(request + '/files', { name: 'statement.txt', mime: 'text/plain', contentBase64: Buffer.from('Statement').toString('base64') }, prep);
      await h.json(request + '/decide', { decision: 'accept' }, prep);
      await h.json(path + '/steps', { ordinal: 1, done: true }, prep);
      const submitted = await h.json(path + '/submit', {}, prep);
      return { client, path, uri: 'blotter://jobs/' + job.id, revision: submitted.job.revision };
    }

    const kept = await submitClient('Cedar Lane');
    const context = await connectReviewer(h, signer);
    const read = await eventReader(h, context, 'events:read context:read');
    const start = await read();
    const anchor = start.events.find(event => event.uri === kept.uri);
    assert.equal(anchor?.type, 'job.submitted');
    const changed = await submitClient('Harbor Studio', { workTypeId: partnerType.id, partnerEmail: ownerEmail });
    const review = (who, revision, decision, note, status = 200) =>
      h.json(changed.path + '/review', { revision, decision, note }, who, status);
    await review(reviewer, changed.revision, 'return', 'Private return note');
    await review(reviewer, changed.revision, 'return', 'Private stale retry', 409);
    const submitted = await h.json(changed.path + '/submit', {}, prep);
    const checked = await review(reviewer, submitted.job.revision, 'signoff', 'Private reviewer note');
    await review(h.owner, checked.job.revision, 'signoff', 'Private partner note');
    await h.json(kept.path + '/review', { revision: kept.revision, decision: 'signoff', note: 'Private final note' }, reviewer);

    const pageArgs = { after: anchor.id, limit: 5 };
    const page = await read(pageArgs);
    assert.deepEqual(page.events.map(event => event.type), ['job.submitted', 'job.returned', 'job.submitted', 'job.reviewed', 'job.signed_off']);
    assert.deepEqual(page.events.map(event => event.actor.person.name), ['prep@example.test', reviewerEmail, 'prep@example.test', reviewerEmail, 'Principal']);
    for (const event of page.events) {
      assert.equal(event.uri, changed.uri);
      assert.deepEqual(Object.keys(event).sort(), ['actor', 'at', 'id', 'type', 'uri']);
      assert.deepEqual(Object.keys(event.actor).sort(), ['kind', 'person']);
      assert.equal(event.actor.kind, 'person');
      assert.deepEqual(Object.keys(event.actor.person).sort(), ['id', 'name']);
      assert.ok(event.actor.person.id && event.id && Number.isFinite(Date.parse(event.at)));
    }
    assert.ok(!JSON.stringify(page).includes('Private '), 'Review notes never enter the MCP page');
    assert.equal(new Set(page.events.map(event => event.id)).size, 5);
    assert.equal(page.cursor, page.events.at(-1).id);
    assert.deepEqual(await read(pageArgs), page);
    const tail = await read({ after: page.cursor, limit: 1 });
    assert.deepEqual(tail.events.map(event => [event.uri, event.type]), [[kept.uri, 'job.signed_off']]);
    const foreignGrant = await accessToken(context, { scope: 'events:read context:read', business: 'other-practice' });
    const denied = await requestEvents(h, foreignGrant, pageArgs);
    assert.equal(denied.status, 401);
    assert.equal((await denied.json()).result, undefined);
    const eventsOnly = await eventReader(h, context, 'events:read');
    assert.ok(!(await eventsOnly()).events.some(event => event.uri.startsWith('blotter://jobs/')));

    await h.json('/access/people', { email: reviewerEmail, readOnly: false, clientIds: [kept.client.id] }, h.owner);
    const narrowed = await read(pageArgs);
    assert.deepEqual(narrowed.events.filter(event => event.uri.startsWith('blotter://jobs/')), tail.events);
    assert.ok(!JSON.stringify(narrowed).includes(changed.uri));
    const fresh = await read();
    assert.deepEqual(fresh.events.filter(event => event.uri.startsWith('blotter://jobs/')), [anchor, ...tail.events]);
  } finally { await h.close(); }
});

test('BASE-AGENT-010 / deliverable approval and automation publish only committed review requests with their own actor', async () => {
  const { h, signer } = await reviewHarness();
  try {
    const practice = await automationFixture(h);
    const job = await practice.start();
    const path = '/jobs/' + job.id;
    const context = await connectReviewer(h, signer);
    const read = await eventReader(h, context, 'events:read context:read');
    const events = async () => (await read()).events.filter(event => event.uri === 'blotter://jobs/' + job.id);
    const send = title => h.json(path + '/deliverables', { title, name: 'report.txt', mime: 'text/plain',
      contentBase64: Buffer.from('Draft').toString('base64'), submitOnApproval: true }, practice.prep);
    const approve = (version, status = 200) => h.json(`/portal/${tokenOf(version)}/deliverables/${version.id}/decide`,
      { decision: 'approve', sha256: version.sha256, name: 'Client-entered text', comment: 'Private approval note' }, '', status);

    const early = await send('Draft report');
    assert.equal((await approve(early)).movedJob, false);
    assert.deepEqual(await events(), []);

    const request = '/requests/' + (await practice.detail(job.id)).requests[0].id;
    await h.json(request + '/files', { name: 'evidence.txt', mime: 'text/plain', contentBase64: Buffer.from('Evidence').toString('base64') }, practice.prep);
    await h.json(request + '/decide', { decision: 'accept' }, practice.prep);
    await h.json(path + '/steps', { ordinal: 1, done: true }, practice.prep);
    const final = await send('Final report');
    assert.equal((await approve(final)).movedJob, true);
    await approve(final, 409);
    const submitted = await events();
    assert.deepEqual(submitted.map(event => event.type), ['job.submitted']);
    assert.equal(submitted[0].actor.kind, 'person');
    assert.equal(submitted[0].actor.person.name, 'Alex Rivera');
    assert.ok(submitted[0].actor.person.id);
    assert.doesNotMatch(JSON.stringify(submitted), /Private approval note|Client-entered text/);

    const { revision } = (await practice.detail(job.id)).job;
    await h.json(path + '/review', { revision, decision: 'return', note: 'Needs another review' }, practice.reviewer);
    const rule = await practice.rule({ kind: 'due', at: '2020-01-01T00:00:00Z' }, { kind: 'status', stage: 'in_review' });
    await practice.run();
    await practice.run();
    const replay = await events();
    assert.deepEqual(replay.map(event => event.type), ['job.submitted', 'job.returned', 'job.submitted']);
    assert.deepEqual(replay[0], submitted[0]);
    const actor = replay[2].actor;
    assert.equal(actor.kind, 'agent');
    assert.equal(actor.agent.id, rule.id);
    assert.equal(actor.for.name, 'Principal');
    assert.ok(actor.for.id);
  } finally { await h.close(); }
});
