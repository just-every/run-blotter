// One-off Karbon work CSV: resolve existing native records and review before writing.
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index';
import { clientGrantSql } from '../access-sql';
import { insertJob } from '../jobs';
import { atomic, audit, Fault, guard, human, id, insist, need, stmt, type Actor, type Data } from '../model';
import { historyRow, STAGE_LABELS, stageSql } from '../statuses';
import { parseCsv } from './csv';

const columns = {
  sourceId: ['Work Item Key', 'Work Key', 'Work Item ID', 'Work ID'],
  title: ['Work Title', 'Work Item Title', 'Title', 'Work Item', 'Work Name', 'Work'],
  client: ['Client Name', 'Client'],
  workType: ['Work Type', 'Work Item Type'],
  status: ['Primary Status', 'Status', 'Work Status'],
  subStatus: ['Sub-status', 'Secondary Status'],
  preparer: ['Assignee Email', 'Assignee Email Address', 'Assignee', 'Assigned To', 'Preparer'],
  reviewer: ['Reviewer Email', 'Reviewer'],
  manager: ['Manager Email', 'Manager'],
  partner: ['Partner Email', 'Partner'],
  periodStart: ['Period Start', 'Start Date'],
  dueDate: ['Due Date'],
  repeating: ['Work Schedule Key', 'Series ID', 'Repeating Schedule', 'Repeat Frequency', 'Repeating'],
} as const;
type Field = keyof typeof columns;
const fields = Object.keys(columns) as Field[];
const required: Field[] = ['sourceId', 'title', 'client', 'workType', 'status', 'preparer', 'periodStart', 'dueDate'];
const roles = ['preparer', 'reviewer', 'manager', 'partner'] as const;
type JobRole = typeof roles[number];
const stageAliases = new Map([
  ...Object.entries(STAGE_LABELS).flatMap(([key, label]) => [[key, key], [label.toLowerCase(), key]] as [string, string][]),
  ['ready to start', 'ready'], ['ready', 'ready'],
]);
// Match SQLite's built-in lower() so exact non-ASCII names also reach the resolver.
const normalized = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase());
const headerKey = (value: string) => normalized(value).replace(/[\s_-]+/g, '');
const hash = (value: unknown) => sha256(canonicalJson(value));
const MAX_ROWS = 100;
const MAX_BYTES = 250_000;

function workCsv(raw: unknown) {
  insist(typeof raw === 'string' && new TextEncoder().encode(raw).length <= MAX_BYTES, 'Choose a Karbon work CSV of at most 250 KB');
  insist(!raw.includes('\0'), 'The CSV contains a NUL character');
  const { headers, rows } = parseCsv(raw);
  insist(rows.length > 0 && rows.length <= MAX_ROWS, 'Choose a CSV with 1 to 100 work rows');
  const byName = new Map(headers.map(header => [headerKey(header), header]));
  insist(byName.size === headers.length, 'The CSV needs unique column names');
  const candidates = Object.fromEntries(fields.map(field => [
    field, columns[field].map(headerKey).flatMap(key => byName.get(key) ?? []),
  ])) as Record<Field, string[]>;
  for (const field of required) insist(candidates[field].length, `Karbon work CSV needs a ${columns[field][0]} column`);
  const recognized = new Set(Object.values(candidates).flat());
  return {
    csv: raw,
    ignoredColumns: headers.filter(header => !recognized.has(header)),
    rows: rows.map(({ line, value }) => {
      const used = new Set(candidates.repeating);
      const values = Object.fromEntries(fields.map(field => {
        const header = candidates[field].find(name => value[name].trim());
        if (header) used.add(header);
        return [field, header ? value[header].trim() : ''];
      })) as Record<Field, string>;
      values.repeating = candidates.repeating.map(header => value[header].trim()).find(flag => !['', 'no', 'false', 'none', '0'].includes(normalized(flag))) ?? '';
      const discardedFields = headers.filter(header => value[header].trim() && !used.has(header));
      return { line, ...values, discardedFields, sourceDigest: sha256(values.sourceId), rowDigest: hash(values) };
    }),
  };
}
type WorkRow = ReturnType<typeof workCsv>['rows'][number];

function calendarDate(value: string) {
  // Karbon can be saved from Excel with US dates or its ISO date columns.
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = us ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const time = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(+time) && time.toISOString().slice(0, 10) === iso ? iso : null;
}

type Snapshot = { sql: string; args: unknown[]; value: string };
async function snapshot(db: D1Database, query: string, ...args: unknown[]) {
  const sql = `SELECT json_group_array(json(row_json)) AS snapshot FROM (${query})`;
  const value = (await stmt(db, sql, ...args).first<string>('snapshot'))!;
  return { sql, args, value, rows: JSON.parse(value) as Data[] };
}
const inputValues = (rows: WorkRow[], field: Field) => JSON.stringify([...new Set(rows.map(row => normalized(row[field])))]);
const destination = (job: Data) => [job.clientId, job.templateId, job.periodStart];
const keyOf = (job: Data) => JSON.stringify(destination(job));
const matchesName = (records: Data[], value: string) => records.filter(record => normalized(record.name) === normalized(value));

async function catalog(db: D1Database, rows: WorkRow[]) {
  const [clients, types, statuses, people, sources] = await Promise.all([
    snapshot(db, `SELECT json_object('id',id,'name',name) row_json FROM b_clients
      WHERE lifecycle='active' AND merged_into IS NULL AND lower(name) IN (SELECT value FROM json_each(?)) ORDER BY id`, inputValues(rows, 'client')),
    snapshot(db, `SELECT json_object('id',w.id,'name',w.name,'roles',json(w.roles),'budgetMinutes',w.budget_minutes,'template',
      CASE WHEN t.id IS NOT NULL THEN json_object('id',t.id,'name',t.name,'recurrence',t.recurrence,'currency',t.currency) END) row_json
      FROM b_work_types w LEFT JOIN b_templates t ON t.id=w.template_id WHERE lower(w.name) IN (SELECT value FROM json_each(?)) ORDER BY w.id`, inputValues(rows, 'workType')),
    snapshot(db, `SELECT json_object('id',id,'name',name,'stage',stage,'types',json(work_types),'protected',efile_ready) row_json
      FROM b_sub_statuses WHERE deleted_at IS NULL ORDER BY id`),
    snapshot(db, `SELECT json_object('email',email,'name',name,'role',role) row_json FROM (
      SELECT email,name,role FROM b_members WHERE active=1
      UNION SELECT email,display_name,'owner' FROM oa_operators WHERE role='owner' AND status='active') ORDER BY email,role`),
    snapshot(db, `SELECT json_object('sourceDigest',s.source_digest,'rowDigest',s.row_digest,'reviewDigest',s.review_digest,'jobId',j.id,
      'mapping',json_object('client',c.name,'workType',w.name,'template',t.name,'stage',${stageSql('j')},'subStatus',sub.name,
        'preparer',j.preparer_email,'reviewer',j.reviewer_email,'manager',j.manager_email,'partner',j.partner_email,'periodStart',j.period_start,'dueDate',j.due_date,
        'budgetMinutes',j.budget_minutes)) row_json
      FROM b_karbon_work_sources s JOIN b_jobs j ON j.id=s.job_id JOIN b_clients c ON c.id=j.client_id
      JOIN b_templates t ON t.id=j.template_id LEFT JOIN b_work_types w ON w.id=j.work_type_id LEFT JOIN b_sub_statuses sub ON sub.id=j.sub_status_id
      WHERE s.source_digest IN (SELECT value FROM json_each(?)) ORDER BY s.source_digest`, JSON.stringify(rows.map(row => row.sourceDigest))),
  ]);
  return { clients, types, statuses, people, sources };
}

function resolveRow(row: WorkRow, practice: Awaited<ReturnType<typeof catalog>>, actor: Actor) {
  const reasons: string[] = [];
  const pick = (matches: Data[], value: string, label: string) => {
    if (matches.length === 1) return matches[0];
    reasons.push(matches.length ? `Ambiguous ${label} “${value}”` : value ? `Unknown ${label} “${value}”` : `Missing ${label}`);
    return null;
  };
  const client = pick(matchesName(practice.clients.rows, row.client), row.client, 'client');
  const type = pick(matchesName(practice.types.rows, row.workType), row.workType, 'work type');
  if (type && !type.template) reasons.push('The work type needs a default Blotter template');
  const namedStage = stageAliases.get(normalized(row.status));
  const subLabel = row.subStatus || (!namedStage ? row.status : '');
  const sub = subLabel ? pick(matchesName(practice.statuses.rows, subLabel)
    .filter(candidate => (!namedStage || candidate.stage === namedStage) && (!type || !candidate.types.length || candidate.types.includes(type.id))),
  subLabel, 'status for this work type') : null;
  const stage = namedStage ?? (row.subStatus ? null : sub?.stage ?? null);
  if (!stage && (!subLabel || sub)) reasons.push(`Unknown primary status “${row.status}”`);
  if (stage === 'in_review' || stage === 'completed') reasons.push('Review and completed statuses require native review evidence');
  if (sub?.protected) reasons.push('This status requires native e-file readiness evidence');

  const people = Object.fromEntries(roles.map(role => {
    const value = row[role] || (role === 'reviewer' ? actor.email : '');
    const required = role === 'preparer' || role === 'reviewer' || type?.roles.includes(role);
    if (!value && !required) return [role, null];
    if (role === 'partner' && type && !type.roles.includes(role)) reasons.push('The Blotter work type does not have a partner sign-off role');
    const candidates = practice.people.rows.filter(p => (role === 'preparer' || p.role !== 'preparer') && (normalized(p.email) === normalized(value) || normalized(p.name) === normalized(value)));
    // An exact email identifies the member even if another member uses it as their display name.
    const exactEmail = candidates.filter(p => normalized(p.email) === normalized(value));
    return [role, pick(exactEmail.length ? exactEmail : candidates, value, role === 'preparer' ? 'assignee' : role)?.email ?? null];
  })) as Record<JobRole, string | null>;
  if (people.partner && people.partner === people.preparer) reasons.push('The partner cannot be the preparer');
  if (people.reviewer && people.reviewer === people.preparer && people.reviewer !== actor.email) reasons.push('The reviewer must be different from the assignee');
  const periodStart = calendarDate(row.periodStart), dueDate = calendarDate(row.dueDate);
  if (!periodStart) reasons.push('Missing or invalid period start');
  if (!dueDate) reasons.push('Missing or invalid due date');
  if (!row.sourceId || row.sourceId.length > 200) reasons.push('A work item key of 1–200 characters is required');
  if (!row.title || row.title.length > 200) reasons.push('A work title of 1–200 characters is required');
  if (row.repeating) reasons.push('Repeating work needs a separate schedule migration');

  const budgetMinutes = type?.budgetMinutes ?? null;
  const mapping = { client: client?.name ?? null, workType: type?.name ?? null, template: type?.template?.name ?? null, stage, subStatus: sub?.name ?? null, ...people, periodStart, dueDate, budgetMinutes };
  const values = { clientId: client?.id ?? null, templateId: type?.template?.id ?? null, workTypeId: type?.id ?? null, subStatusId: sub?.id ?? null, stage, periodStart, dueDate, budgetMinutes, ...people };
  return { mapping, values, template: type?.template, reasons };
}

async function prepare(db: D1Database, actor: Actor, raw: unknown) {
  const file = workCsv(raw);
  const practice = await catalog(db, file.rows);
  const sourceCounts = new Map<string, number>();
  for (const row of file.rows) sourceCounts.set(row.sourceDigest, (sourceCounts.get(row.sourceDigest) ?? 0) + 1);
  const sources = new Map(practice.sources.rows.map(source => [source.sourceDigest, source]));
  const proposed = file.rows.map(row => {
    const result = resolveRow(row, practice, actor);
    const source = sources.get(row.sourceDigest);
    const duplicate = sourceCounts.get(row.sourceDigest)! > 1;
    if (duplicate) result.reasons.push('Work item key appears more than once in this file');
    if (!source) return { row, ...result, prior: null };
    if (!source.rowDigest) result.reasons.push('An earlier import of this work item was erased');
    else if (source.rowDigest !== row.rowDigest) result.reasons.push('This work item key was already imported with different values');
    else if (!duplicate) return { row, ...result, reasons: [] as string[], mapping: source.mapping, prior: source };
    return { row, ...result, prior: null };
  });
  const candidates = proposed.filter(item => !item.prior && !item.reasons.length);
  const [conflicts, excluded] = await Promise.all([
    snapshot(db, `SELECT json_object('clientId',j.client_id,'templateId',j.template_id,'periodStart',j.period_start) row_json FROM b_jobs j
      WHERE (j.client_id,j.template_id,j.period_start) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]') FROM json_each(?))
      ORDER BY j.id`, JSON.stringify(candidates.map(item => destination(item.values)))),
    snapshot(db, `SELECT json_object('clientId',pairs.client_id,'email',pairs.email) row_json FROM (
      SELECT DISTINCT json_extract(value,'$[0]') client_id,json_extract(value,'$[1]') email FROM json_each(?)
      ) pairs WHERE NOT ${clientGrantSql('pairs.client_id', 'pairs.email', 'pairs.email=?')} ORDER BY pairs.client_id,pairs.email`,
    JSON.stringify(candidates.flatMap(({values}) => roles.filter(role => values[role]).map(role => [values.clientId, values[role]]))), actor.email),
  ]);
  const reserved = new Set(conflicts.rows.map(keyOf)), periodCounts = new Map<string, number>();
  for (const item of candidates) {
    const key = keyOf(item.values);
    periodCounts.set(key, (periodCounts.get(key) ?? 0) + 1);
  }
  for (const { values, reasons } of candidates) {
    const key = keyOf(values);
    if (reserved.has(key)) reasons.push('A Blotter job already uses this client, template and period');
    if (periodCounts.get(key)! > 1) reasons.push('Multiple rows map to the same client, template and period');
    for (const role of roles) if (excluded.rows.some(p => p.clientId === values.clientId && p.email === values[role])) reasons.push(`The ${role} cannot access this client`);
  }
  const entries = proposed.map(item => ({
    ...item,
    reviewDigest: item.prior?.reviewDigest ?? hash([item.row.line, item.row.rowDigest, item.mapping, item.values, item.template ?? null, item.reasons]),
  }));
  const fingerprint = hash(['karbon-work-v1', file.csv, entries.map(entry => entry.reviewDigest)]);
  return { entries, fingerprint, ignoredColumns: file.ignoredColumns, snapshots: [...Object.values(practice), conflicts, excluded] };
}

function report(plan: Awaited<ReturnType<typeof prepare>>, created = new Map<number, string>()) {
  const counts = { input: plan.entries.length, ready: 0, imported: 0, alreadyImported: 0, held: 0 };
  const rows = plan.entries.map(({ row, mapping, reasons, prior }) => {
    const importedId = created.get(row.line);
    const outcome = reasons.length ? 'held' : prior ? 'alreadyImported' : importedId ? 'imported' : 'ready';
    counts[outcome]++;
    const { line, sourceId, title, client, workType, status, subStatus, preparer, reviewer, manager, partner, periodStart, dueDate, discardedFields } = row;
    return { line, sourceId, title, source: { client, workType, status, subStatus, preparer, reviewer, manager, partner, periodStart, dueDate }, discardedFields,
      mapping: { ...mapping, stageLabel: STAGE_LABELS[mapping.stage] ?? null }, reasons, outcome, jobId: importedId ?? prior?.jobId ?? null };
  });
  return { fingerprint: plan.fingerprint, ignoredColumns: plan.ignoredColumns, counts, rows };
}

export async function karbonWorkImport(db: D1Database, actor: Actor, op: 'preview' | 'commit', body: Data) {
  human(actor); need(actor, 'owner');
  insist(actor.channel === 'person' && !actor.automation, 'Only the principal can import Karbon work', 403);
  const plan = await prepare(db, actor, body.csv);
  if (op === 'preview') return report(plan);

  insist(body.fingerprint === plan.fingerprint, 'The file or its mappings changed. Preview the Karbon work again.', 409);
  const ready = plan.entries.filter(item => !item.prior && !item.reasons.length);
  if (!ready.length) return report(plan);
  const checks = plan.snapshots.flatMap(({ sql, args, value }: Snapshot) => guard(db, `(${sql})=?`, ...args, value));
  const created = new Map<number, string>();
  const writes = ready.flatMap(({ row, values, template, reviewDigest }) => {
    const jobId = id();
    created.set(row.line, jobId);
    return [
      insertJob(db, actor, template, { ...values, id: jobId, title: row.title, dueNote: 'Recorded in the Karbon work export', feeCents: 0 }),
      stmt(db, 'INSERT INTO b_karbon_work_sources(source_digest,source_id,row_digest,review_digest,job_id) VALUES(?,?,?,?,?)', row.sourceDigest, row.sourceId, row.rowDigest, reviewDigest, jobId),
      historyRow(db, jobId, { stage: null, sub: null }, { stage: values.stage, sub: values.subStatusId ?? null }, actor.email),
      audit(db, actor, 'job.karbon_imported', jobId, 'Karbon work export'),
    ];
  });
  try {
    await atomic(db, actor, [...checks, ...writes]);
  } catch (error) {
    // A concurrent exact commit may have already created the jobs. Recheck authority
    // and the exact reviewed plan before returning a replay result.
    if (!(error instanceof Fault) || error.status !== 409) throw error;
    const retry = await prepare(db, actor, body.csv);
    const current = await stmt(db, "SELECT 1 FROM oa_operators WHERE id=? AND email=? AND status='active' AND role='owner'", actor.id, actor.email).first();
    if (current && retry.fingerprint === body.fingerprint && retry.entries.every(entry => entry.prior || entry.reasons.length)) return report(retry);
    throw error;
  }
  return report(plan, created);
}
