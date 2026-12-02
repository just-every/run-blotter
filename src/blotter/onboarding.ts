// Native scope mapping, setup review and principal-approved recurring work.
import { documentText } from './pdf-text';
import { atomic, audit, date, digest, Fault, guard, human, id, insist, integer, now, rows, stmt, text, type Actor, type Data } from './model';
import { ruleApprovalStatements, ruleBody } from './recurrence';

const normalize = (value: string) => value.replace(/\s+/g, ' ').trim();

/** Keep the source label honest: recorded letters are not native signatures. */
export async function signedSource(db: D1Database, clientId: string, body: Data) {
  const kind = body.source?.kind, sourceId = text(body.source?.id, 'Signed scope source', 100);
  insist(kind === 'engagement' || kind === 'signature', 'Choose a recorded engagement or completed signed document');
  const record = kind === 'engagement'
    ? await stmt(db, 'SELECT id,sha256,content_base64 bytes,mime,name,label FROM b_engagements WHERE id=? AND client_id=? AND erased_at IS NULL', sourceId, clientId).first<Data>()
    : await stmt(db, `SELECT s.id,s.signed_sha256 sha256,s.signed_base64 bytes,'application/pdf' mime,s.source_name name,
        'Signed through Blotter; identity not verified; scope mapping declared by the principal' label
        FROM b_signatures s JOIN b_jobs j ON j.id=s.job_id
        WHERE s.id=? AND j.client_id=? AND s.status='completed' AND s.erased_at IS NULL`, sourceId, clientId).first<Data>();
  insist(record?.bytes, 'Available signed scope not found on this client', 404);
  const bytes = Uint8Array.from(atob(record.bytes), c => c.charCodeAt(0));
  insist(await digest(bytes) === record.sha256, 'Signed scope integrity check failed', 409);
  const words = normalize(await documentText(record.mime, record.name, bytes));
  insist(words, 'This signed document has no readable scope text. Supply a readable signed letter; no scope is guessed.', 409);
  return { kind, record, words, href: kind === 'engagement' ? `/api/blotter/engagements/${sourceId}/file` : `/api/blotter/signatures/${sourceId}/files/signed` };
}

/** Principal-only discovery of current signed sources and retained review records. */
export async function onboardingContext(db: D1Database, actor: Actor, clientId: string) {
  human(actor); insist(actor.role === 'owner' && !actor.automation, 'Only the principal can read onboarding scope reviews', 403);
  insist(await stmt(db, "SELECT 1 FROM b_clients WHERE id=? AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL", clientId).first(), 'Active client not found', 404);
  const sources = await rows(db, `SELECT id,'engagement' kind,title,label FROM b_engagements
    WHERE client_id=? AND erased_at IS NULL AND content_base64 IS NOT NULL
    UNION ALL SELECT s.id,'signature' kind,s.title,'Signed through Blotter; identity not verified; scope mapping declared by the principal' label
    FROM b_signatures s JOIN b_jobs j ON j.id=s.job_id
    WHERE j.client_id=? AND s.status='completed' AND s.erased_at IS NULL AND s.signed_base64 IS NOT NULL`, clientId, clientId);
  const plans = await rows(db, 'SELECT id,status,source_kind,source_id,decided_by,decided_at FROM b_onboarding_plans WHERE client_id=? ORDER BY decided_at,id', clientId);
  return { sources, plans };
}

/** A deterministic, write-free setup proposal apart from its content-free audit event. */
export async function previewOnboarding(db: D1Database, actor: Actor, clientId: string, body: Data) {
  human(actor);
  // The source doors already reserve practitioner-recorded letters to the principal.
  insist(actor.role === 'owner' && !actor.automation, 'Only the principal can map signed scope for onboarding', 403);
  const client = await stmt(db, "SELECT id,revision FROM b_clients WHERE id=? AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL", clientId).first<Data>();
  insist(client, 'Active client not found', 404);
  const source = await signedSource(db, clientId, body);
  insist(Array.isArray(body.services) && body.services.length > 0 && body.services.length <= 20, 'Map between 1 and 20 signed services');
  const items: Data[] = [], services: Data[] = [], templateGuards: D1PreparedStatement[] = [];
  const seen = new Set<string>();
  for (const [index, value] of body.services.entries()) {
    insist(value && typeof value === 'object' && !Array.isArray(value), 'Supply a service mapping');
    const kind = value.kind;
    insist(kind === 'tax' || kind === 'bookkeeping', 'Choose tax or bookkeeping for this setup mapping');
    const quote = normalize(text(value.quote, 'Exact signed scope quote', 2000));
    insist(source.words.includes(quote), 'Every service must cite an exact quote from the signed document', 409);
    const templateId = text(value.templateId, 'Work template', 100);
    insist(!seen.has(templateId), 'Map each work template once'); seen.add(templateId);
    const template = await stmt(db, 'SELECT id,name,recurrence,steps,requests,questions FROM b_templates WHERE id=?', templateId).first<Data>();
    insist(template, 'Work template not found', 404);
    insist(kind !== 'bookkeeping' || ['qbo', 'xero'].includes(value.ledger), 'Choose QBO or Xero for bookkeeping');
    insist(kind !== 'tax' || ['2848', '8821'].includes(value.authorization), 'Choose the authorization form to propose');
    const scope = { index, quote, sourceId: source.record.id, sourceKind: source.kind, sha256: source.record.sha256, href: source.href };
    const add = (type: string, label: string, details: Data = {}) => items.push({ id: `${index}:${type}`, type, label, scope, status: 'proposed', ...details });
    add('client', 'Review client entity against signed scope', { clientId });
    add('contacts', 'Review entity contacts and signer authority');
    add('schedule', 'Review work schedule from template', { templateId, recurrence: template.recurrence });
    if (kind === 'tax') {
      add('prior-return', 'Request prior-year return');
      add('authorization', `Prepare Form ${value.authorization}`, { form: value.authorization, requiresPractitionerReview: true });
    } else {
      add('opening-balances', 'Request opening balances');
      add('ledger', `Invite client to connect ${value.ledger === 'qbo' ? 'QBO' : 'Xero'}`, { provider: value.ledger, connection: 'unavailable: LEDGER-001' });
      add('bank', 'Invite client to arrange bank connection', { connection: 'unavailable: authorized ledger connection required' });
    }
    add('portal', 'Review portal invitation and recipient consent');
    const snapshot = { ...template, steps: JSON.parse(template.steps), requests: JSON.parse(template.requests), questions: JSON.parse(template.questions) };
    services.push({ kind, scope, template: snapshot });
    templateGuards.push(...templateGuard(db, snapshot));
  }
  const contacts = await rows(db, 'SELECT id,revision FROM b_client_contacts WHERE client_id=? AND active=1 ORDER BY id', clientId);
  const fingerprint = await digest(JSON.stringify({ clientId, clientRevision: client.revision, contacts, services, items }));
  const sourceGuard = source.kind === 'engagement'
    ? guard(db, 'EXISTS(SELECT 1 FROM b_engagements WHERE id=? AND client_id=? AND sha256=? AND content_base64 IS NOT NULL AND erased_at IS NULL)', source.record.id, clientId, source.record.sha256)
    : guard(db, "EXISTS(SELECT 1 FROM b_signatures s JOIN b_jobs j ON j.id=s.job_id WHERE s.id=? AND j.client_id=? AND s.signed_sha256=? AND s.signed_base64 IS NOT NULL AND s.status='completed' AND s.erased_at IS NULL)", source.record.id, clientId, source.record.sha256);
  await atomic(db, actor, [
    ...guard(db, "EXISTS(SELECT 1 FROM b_clients WHERE id=? AND revision=? AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL)", clientId, client.revision),
    ...sourceGuard, ...templateGuards,
    audit(db, actor, 'onboarding.previewed', clientId, JSON.stringify({ sourceId: source.record.id, sourceKind: source.kind, fingerprint, itemCount: items.length })),
  ]);
  return { clientId, clientRevision: client.revision, contactStamp: contacts.map(contact => contact.id + ':' + contact.revision).join(','), status: 'preview', fingerprint, source: { id: source.record.id, kind: source.kind, label: source.record.label, sha256: source.record.sha256, href: source.href },
    services, items, coverage: 'Principal-declared scope mapping checked against readable signed text; completeness and interpretation require human review.',
    execution: 'Unavailable: this preview sends nothing, grants no access, creates no work, changes no fee or signature and cannot approve a plan.' };
}

/** Review records selected items; it confers no permission to send or connect. */
export async function reviewOnboarding(db: D1Database, actor: Actor, clientId: string, body: Data) {
  const preview = await previewOnboarding(db, actor, clientId, body);
  insist(body.fingerprint === preview.fingerprint, 'The scope, client or template changed. Preview again before reviewing.', 409);
  const reason = text(body.reason, 'Review reason', 1000);
  insist(Array.isArray(body.selectedItemIds) && body.selectedItemIds.length > 0 && new Set(body.selectedItemIds).size === body.selectedItemIds.length, 'Select distinct setup items');
  const selected: string[] = body.selectedItemIds;
  insist(selected.every(value => typeof value === 'string' && preview.items.some(item => item.id === value)), 'Only items in the current preview may be selected');
  const selection = preview.items.filter(item => selected.includes(item.id)).map(item => item.id);
  const existing = await stmt(db, 'SELECT * FROM b_onboarding_plans WHERE client_id=? AND source_kind=? AND source_id=?', clientId, preview.source.kind, preview.source.id).first<Data>();
  if (existing) {
    insist(existing.status === 'reviewed' && existing.fingerprint === preview.fingerprint && existing.selection === JSON.stringify(selection), 'This signed scope already has a different or held review; it cannot be replayed.', 409);
    return onboardingPlan(db, actor, clientId, existing.id);
  }
  const planId = crypto.randomUUID(), at = new Date().toISOString();
  await atomic(db, actor, [
    ...livePlanSource(db, clientId, preview.source),
    ...mappingGuards(db, clientId, preview, preview.services.map(service => service.template)),
    stmt(db, `INSERT INTO b_onboarding_plans(id,client_id,source_kind,source_id,fingerprint,plan,selection,decided_by,decision_reason,decided_at,revision) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      planId, clientId, preview.source.kind, preview.source.id, preview.fingerprint, JSON.stringify(preview), JSON.stringify(selection), actor.email, reason, at, crypto.randomUUID()),
    audit(db, actor, 'onboarding.reviewed', clientId, JSON.stringify({ planId, selected: selection, removed: preview.items.filter(item => !selected.includes(item.id)).map(item => item.id) })),
  ]);
  return onboardingPlan(db, actor, clientId, planId);
}

function livePlanSource(db: D1Database, clientId: string, source: Data) {
  return [...guard(db, "EXISTS(SELECT 1 FROM b_clients WHERE id=? AND lifecycle='active' AND merged_into IS NULL AND erased_at IS NULL)", clientId),
    ...(source.kind === 'engagement'
      ? guard(db, 'EXISTS(SELECT 1 FROM b_engagements WHERE id=? AND client_id=? AND sha256=? AND content_base64 IS NOT NULL AND erased_at IS NULL)', source.id, clientId, source.sha256)
      : guard(db, "EXISTS(SELECT 1 FROM b_signatures s JOIN b_jobs j ON j.id=s.job_id WHERE s.id=? AND j.client_id=? AND s.signed_sha256=? AND s.signed_base64 IS NOT NULL AND s.status='completed' AND s.erased_at IS NULL)", source.id, clientId, source.sha256))];
}

function templateGuard(db: D1Database, template: Data) {
  return guard(db, 'EXISTS(SELECT 1 FROM b_templates WHERE id=? AND name=? AND recurrence=? AND json(steps)=? AND json(requests)=? AND json(questions)=?)',
    template.id, template.name, template.recurrence, JSON.stringify(template.steps), JSON.stringify(template.requests), JSON.stringify(template.questions));
}

function mappingGuards(db: D1Database, clientId: string, mapping: Data, templates: Data[]) {
  return [
    ...guard(db, 'EXISTS(SELECT 1 FROM b_clients WHERE id=? AND revision=?)', clientId, mapping.clientRevision),
    ...guard(db, "COALESCE((SELECT group_concat(stamp,',') FROM (SELECT id||':'||revision stamp FROM b_client_contacts WHERE client_id=? AND active=1 ORDER BY id)),'')=?", clientId, mapping.contactStamp),
    ...templates.flatMap(template => templateGuard(db, template)),
  ];
}

async function loadPlan(db: D1Database, actor: Actor, clientId: string, planId: string) {
  human(actor); insist(actor.role === 'owner' && !actor.automation, 'Only the principal can read onboarding scope reviews', 403);
  const record = await stmt(db, `SELECT p.* FROM b_onboarding_plans p JOIN b_clients c ON c.id=p.client_id WHERE p.id=? AND p.client_id=? AND c.lifecycle='active' AND c.erased_at IS NULL AND c.merged_into IS NULL`, planId, clientId).first<Data>();
  insist(record, 'Onboarding plan not found', 404);
  // No retained scope is disclosed after the source has been erased.
  const mapping = JSON.parse(record.plan);
  const source = await signedSource(db, clientId, { source: { kind: record.source_kind, id: record.source_id } });
  insist(source.record.sha256 === mapping.source.sha256, 'Signed scope changed; the mapping is stale', 409);
  const selection: string[] = JSON.parse(record.selection), progress = JSON.parse(record.progress);
  const review = { id: record.id, status: record.status, revision: record.revision, fingerprint: record.fingerprint, source: mapping.source,
    decidedBy: record.decided_by, decidedAt: record.decided_at, reason: record.decision_reason,
    items: (mapping.items as Data[]).map((item): Data => ({ ...item, selected: selection.includes(item.id), progress: progress[item.id] ?? null })),
    scheduleLaunch: mapping.scheduleLaunch?.receipt ?? null,
    execution: 'No invitation, request, access grant, signature, connection or billing action is executed by this review.' };
  return { review, mapping, source };
}

export async function onboardingPlan(db: D1Database, actor: Actor, clientId: string, planId: string) {
  return (await loadPlan(db, actor, clientId, planId)).review;
}

/** Reuse a reviewed mapping only while its source and reviewed context are current. */
export async function reviewedOnboardingMapping(db: D1Database, actor: Actor, clientId: string, planId: string) {
  const { review, mapping: plan, source } = await loadPlan(db, actor, clientId, planId);
  insist(review.status === 'reviewed', 'Restored scope reviews are held; select a current reviewed mapping', 409);
  const client = await stmt(db, 'SELECT revision FROM b_clients WHERE id=?', clientId).first<Data>();
  const contacts = await rows(db, 'SELECT id,revision FROM b_client_contacts WHERE client_id=? AND active=1 ORDER BY id', clientId);
  insist(client?.revision === plan.clientRevision && contacts.map(c => c.id + ':' + c.revision).join(',') === plan.contactStamp,
    'Client or contact authority changed; the scope mapping is stale', 409);
  for (const service of plan.services) {
    const current = await stmt(db, 'SELECT id,name,recurrence,steps,requests,questions FROM b_templates WHERE id=?', service.template.id).first<Data>();
    insist(current && ['id','name','recurrence','steps','requests','questions'].every(key =>
      (['steps','requests','questions'].includes(key) ? JSON.stringify(JSON.parse(current[key])) : current[key]) ===
      (typeof service.template[key] === 'object' ? JSON.stringify(service.template[key]) : service.template[key])),
    'Work template changed; the scope mapping is stale', 409);
    insist(source.words.includes(service.scope.quote), 'The mapped quote is unavailable in the signed source', 409);
  }
  return { review, services: plan.services as Data[], source };
}

/** Activate only the reviewed schedules, together with their portable launch receipt. */
export async function launchOnboardingSchedules(db: D1Database, actor: Actor, clientId: string, planId: string, body: Data) {
  const current = await loadPlan(db, actor, clientId, planId);
  const { review, mapping } = current;
  insist(review.status === 'reviewed', 'Restored plans are held; schedules cannot be launched', 409);
  const selected = review.items.filter(item => item.type === 'schedule' && item.selected);
  insist(selected.length, 'This review has no selected schedules', 409);
  insist(Array.isArray(body.schedules) && body.schedules.length === selected.length, 'Configure each selected schedule once', 409);
  const inputs = selected.map(item => {
    const matches = body.schedules.filter((input: Data | null) => input?.itemId === item.id);
    insist(matches.length === 1, 'Configure only the selected schedules, once each', 409);
    const input = matches[0];
    return { itemId: item.id, firstPeriod: date(input.firstPeriod, 'First period starts'),
      dueDays: integer(input.dueDays, 'Due days after the period ends', 0, 366), dueNote: text(input.dueNote, 'Where the due-date rule comes from', 300),
      preparerEmail: text(input.preparerEmail, 'Preparer', 254).toLowerCase(), reviewerEmail: text(input.reviewerEmail, 'Reviewer', 254).toLowerCase() };
  });
  const fingerprint = await digest(JSON.stringify(inputs));
  const replay = (saved: typeof current) => {
    insist(saved.review.status === 'reviewed' && saved.mapping.scheduleLaunch.fingerprint === fingerprint,
      'This review already has a different or held schedule launch', 409);
    return saved.review;
  };
  if (mapping.scheduleLaunch) return replay(current);
  insist(review.revision === body.revision, 'Plan changed; refresh before launching schedules', 409);
  insist(inputs.every(input => input.preparerEmail !== input.reviewerEmail || input.preparerEmail === actor.email),
    'Choose a different reviewer for each preparer. The principal may assign both roles to themselves.');
  const templates: Data[] = selected.map(item => mapping.services[item.scope.index].template);
  const rules = await Promise.all(inputs.map((input, index) => ruleBody(db, { ...input, clientId, templateId: templates[index].id })));
  const schedules = rules.map((rule, index) => ({ itemId: inputs[index].itemId, ruleId: id(), templateId: rule.template_id,
    templateName: templates[index].name, firstPeriod: rule.first_period, preparerEmail: rule.preparer_email, reviewerEmail: rule.reviewer_email }));
  const at = now(), receipt = { launchedBy: actor.email, launchedAt: at, schedules };
  try {
    await atomic(db, actor, [
      ...livePlanSource(db, clientId, review.source),
      ...mappingGuards(db, clientId, mapping, templates),
      ...guard(db, "EXISTS(SELECT 1 FROM b_onboarding_plans WHERE id=? AND client_id=? AND revision=? AND status='reviewed' AND json_extract(plan,'$.scheduleLaunch') IS NULL)", planId, clientId, review.revision),
      ...rules.flatMap((rule, index) => ruleApprovalStatements(db, actor, schedules[index].ruleId, rule)),
      stmt(db, "UPDATE b_onboarding_plans SET plan=json_set(plan,'$.scheduleLaunch',json(?)),revision=? WHERE id=?", JSON.stringify({ fingerprint, receipt }), id(), planId),
      audit(db, actor, 'onboarding.schedules_launched', clientId, JSON.stringify({ planId, sourceId: review.source.id, schedules: schedules.map(({ itemId, ruleId }) => ({ itemId, ruleId })) })),
    ]);
  } catch (error) {
    if (!(error instanceof Fault) || error.status !== 409) throw error;
    // Identical concurrent requests share the committed receipt. Other conflicts still refuse.
    const saved = await loadPlan(db, actor, clientId, planId);
    if (saved.mapping.scheduleLaunch) return replay(saved);
    const conflict = await stmt(db, `SELECT t.name FROM b_recurrence_rules r JOIN b_templates t ON t.id=r.template_id
      WHERE r.client_id=? AND r.template_id IN (SELECT value FROM json_each(?)) ORDER BY t.name LIMIT 1`,
      clientId, JSON.stringify(templates.map(template => template.id))).first<Data>();
    if (conflict) throw new Fault(`This client already has a recurring rule for ${conflict.name}. Manage it under Recurring work.`, 409);
    throw error;
  }
  return onboardingPlan(db, actor, clientId, planId);
}

/** Human-entered progress is an observation, never provider verification. */
export async function recordOnboardingProgress(db: D1Database, actor: Actor, clientId: string, planId: string, body: Data) {
  const plan = await onboardingPlan(db, actor, clientId, planId);
  insist(plan.status === 'reviewed', 'Restored plans are held; no execution or progress replay is allowed', 409);
  insist(body.revision === plan.revision, 'Plan changed; refresh before recording progress', 409);
  const itemId = text(body.itemId, 'Setup item', 100), item = plan.items.find((item: Data) => item.id === itemId);
  insist(item?.selected, 'Only selected setup items can receive progress', 409);
  insist(['received','blocked','pending'].includes(body.state), 'Choose received, blocked or pending');
  const note = text(body.note, 'Observed evidence or blocker', 1000), nextAction = text(body.nextAction, 'Next action and due condition', 1000);
  // ct approved principal custody for this native subset on 25 October 2026.
  insist(body.ownerEmail === actor.email, 'The principal owns onboarding observations in this native subset', 403);
  const progress = Object.fromEntries(plan.items.filter((value: Data) => value.progress).map((value: Data) => [value.id, value.progress]));
  const previous = progress[itemId];
  const history = previous ? [...(previous.history ?? []), Object.fromEntries(Object.entries(previous).filter(([key]) => key !== 'history'))] : [];
  progress[itemId] = { history, state: body.state, note, nextAction, ownerEmail: actor.email, recordedBy: actor.email, recordedAt: new Date().toISOString(),
    verification: 'Practitioner-recorded observation; no provider connection or client response is independently verified',
    chaseDraft: body.state === 'received' ? null : `Please complete the setup item: ${item.label}. Your accountant will review the response.` };
  await atomic(db, actor, [
    ...livePlanSource(db, clientId, plan.source),
    ...guard(db, "EXISTS(SELECT 1 FROM b_onboarding_plans WHERE id=? AND client_id=? AND revision=? AND status='reviewed')", planId, clientId, plan.revision),
    stmt(db, 'UPDATE b_onboarding_plans SET progress=?,revision=? WHERE id=?', JSON.stringify(progress), crypto.randomUUID(), planId),
    audit(db, actor, 'onboarding.progress_recorded', clientId, JSON.stringify({ planId, itemId, state: body.state, ownerEmail: actor.email })),
  ]);
  return onboardingPlan(db, actor, clientId, planId);
}
