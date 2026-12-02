import type { FirstRunContent } from '@runeditrun/rer/modules/first-run';
import type { Bindings } from '../auth.server';
import manifest from '../first-run.json';
import { currency } from './currency';
import { id, insist, lines, now, optional, stmt, text } from './model';

const installer = 'installer';
const templateId = 'first-run-bookkeeping';
const { content } = manifest as typeof manifest & { content?: FirstRunContent };
export const companyContent = content;

function auditWrite(db: D1Database, action: string, objectId: string, detail: string, at: string) {
  // In the same batch, changes() is the number of rows changed by the preceding statement.
  return stmt(db, 'INSERT INTO b_audit(id,actor,action,object_id,detail,at) SELECT ?,?,?,?,?,? WHERE changes()>0',
    id(), installer, action, objectId, detail, at);
}

function starterLines(value: unknown, field: 'steps' | 'requests') {
  const label = `company.starterTemplate.${field}`;
  insist(Array.isArray(value), `${label}: supply an array of text`);
  return lines(value.map(entry => text(entry, label, 200)), label);
}

export function validateCompanyContent(input: FirstRunContent) {
  const name = text(input.name, 'Firm name', 120);
  const { locale } = input;
  insist(locale === 'en-US' || locale === 'en-AU', 'Choose en-US or en-AU for the Blotter firm locale');
  const settings = {
    locale, currency: currency(input.currency), timeZone: text(input.timeZone, 'Time zone', 100),
    ...(Array.isArray(input.offers) && input.offers.length
      ? { services: lines(input.offers.map(offer => offer?.name), 'Service lines', 50) } : {}),
  };
  const welcome = optional(input.about, 'Welcome message', 500);
  const template = input.starterTemplate;
  insist(template && typeof template === 'object' && !Array.isArray(template), 'Supply a starter job template');
  const { name: title, recurrence, steps, requests } = template as Record<string, unknown>;
  insist(recurrence === 'monthly' || recurrence === 'quarterly' || recurrence === 'annual', 'Choose a monthly, quarterly or annual starter job');
  const templateName = text(title, 'Template name', 120);
  return { name, settings, welcome, recurrence, templateName, checklist: starterLines(steps, 'steps'), documents: starterLines(requests, 'requests') };
}

export async function applyFirstRun({ DB: db }: Bindings, input: FirstRunContent) {
  const { name, settings, welcome, recurrence, templateName, checklist, documents } = validateCompanyContent(input);
  const at = now();

  await db.batch([
    stmt(db, `INSERT INTO b_firm(id,name,settings,set_by,set_at) VALUES(1,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=COALESCE(NULLIF(b_firm.name,''),excluded.name),
        settings=json_patch(excluded.settings,b_firm.settings)
      WHERE b_firm.name='' OR EXISTS(SELECT 1 FROM json_each(excluded.settings) field
        WHERE json_type(b_firm.settings,'$.'||field.key) IS NULL)`,
    name, JSON.stringify(settings), installer, at),
    auditWrite(db, 'first_run.firm_configured', 'firm', 'Filled unset settings from the company answers', at),
    ...(welcome ? [
      stmt(db, 'INSERT INTO b_portal_branding(id,welcome_message,set_by,set_at) VALUES(1,?,?,?) ON CONFLICT(id) DO NOTHING', welcome, installer, at),
      auditWrite(db, 'first_run.portal_configured', 'portal-branding', 'Set the client portal welcome', at),
    ] : []),
    // Apply the starter only to a practice that has no job template. An earlier
    // installation audit also prevents replacing a starter someone later removes.
    stmt(db, `INSERT INTO b_templates(id,name,recurrence,steps,requests,created_by,created_at,currency)
      SELECT ?,?,?,?,?,?,?,json_extract(settings,'$.currency') FROM b_firm WHERE id=1
        AND NOT EXISTS(SELECT 1 FROM b_templates)
        AND NOT EXISTS(SELECT 1 FROM b_audit WHERE action='first_run.template_saved')`,
    templateId, templateName, recurrence, JSON.stringify(checklist), JSON.stringify(documents), installer, at),
    auditWrite(db, 'first_run.template_saved', templateId, templateName, at),
    stmt(db, `INSERT INTO b_work_types(id,name,template_id,created_by,created_at)
      SELECT 'wt-'||id,name,id,created_by,created_at FROM b_templates WHERE id=? AND changes()>0`, templateId),
  ]);
}

/** Company setup still requires the installation's authenticated, claimed owner. */
export function hasCompanySetup(env: Bindings) {
  return !!companyContent && env.RER_DEMO !== '1';
}

export async function completeCompanySetup(db: D1Database, ownerId: string) {
  const at = now();
  await db.batch([
    stmt(db, `INSERT INTO oa_first_run(singleton,completed_by,completed_at)
      SELECT 1,o.id,? FROM oa_operators o JOIN oa_bootstrap b ON b.claim_id=o.id
      WHERE o.id=? AND o.role='owner' AND o.status='active' ON CONFLICT(singleton) DO NOTHING`,
    Date.parse(at), ownerId),
    auditWrite(db, 'first_run.setup_completed', ownerId, 'Opened the workspace after the claimed owner signed in', at),
  ]);
}
