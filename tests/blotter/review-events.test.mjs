import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs';
import { team } from './erasure-fixture.mjs';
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
  return async scope => {
    const bearer = await accessToken(context, { scope });
    return async (args = {}) => {
      const version = '2026-07-28';
      const response = await h.send('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: tool, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': version } },
      }, '', { Authorization: 'Bearer ' + bearer, Accept: 'application/json', 'MCP-Protocol-Version': version,
        'Mcp-Method': 'tools/call', 'Mcp-Name': tool });
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.ok(Array.isArray(body.result?.structuredContent?.events), 'The MCP tool returned a page of events');
      return body.result.structuredContent;
    };
  };
}

test('BASE-AGENT-010 / review feed replays committed transitions in order and checks current client access', async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const signer = { kid: 'review-test', privateKey: pair.privateKey, installationId: 'blotter-test', issuer: 'https://business.example.test' };
  const h = await harness({ bindings: { RER_OWNER_CLAIM_ISSUER: signer.issuer, RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ [signer.kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) }) } });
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
    const scopedReader = await connectReviewer(h, signer);
    const read = await scopedReader('events:read context:read');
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
    const eventsOnly = await scopedReader('events:read');
    assert.ok(!(await eventsOnly()).events.some(event => event.uri.startsWith('blotter://jobs/')));

    await h.json('/access/people', { email: reviewerEmail, readOnly: false, clientIds: [kept.client.id] }, h.owner);
    const narrowed = await read(pageArgs);
    assert.deepEqual(narrowed.events.filter(event => event.uri.startsWith('blotter://jobs/')), tail.events);
    assert.ok(!JSON.stringify(narrowed).includes(changed.uri));
    const fresh = await read();
    assert.deepEqual(fresh.events.filter(event => event.uri.startsWith('blotter://jobs/')), [anchor, ...tail.events]);
  } finally { await h.close(); }
});
