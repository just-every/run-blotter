import { clientGrantSql } from './access-sql';
import { firmSettings, localClock } from './firm';
import { billed, invoiceAuthority, invoiceAuthorityGuard, invoiceBalanceSql, invoiceHuman } from './invoices-sources';
import { atomic, audit, date, guard, id, insist, integer, now, rows, stmt, text, type Actor, type Data } from './model';
import { clientAuthority } from './permissions';

type Installment = { dueDate: string; amountCents: number };

export const firmBillingDay = async (db: D1Database, at = new Date()) => localClock(await firmSettings(db), at).localDate;
export const currentPlanSql = (invoice: string) => `EXISTS(SELECT 1 FROM b_invoice_installment_plans p WHERE p.invoice_id=${invoice}.id AND p.status='accepted')`;
export const liveInvoiceSql = (invoice: string) => `${invoice}.status='issued' AND ${invoice}.erased_at IS NULL
  AND EXISTS(SELECT 1 FROM b_clients e WHERE e.id=${invoice}.client_id AND e.lifecycle='active' AND e.erased_at IS NULL AND e.merged_into IS NULL)`;
export const billingContactSql = (invoice: string, contact: string) => `EXISTS(SELECT 1 FROM b_client_contacts c
  WHERE c.id=${contact} AND c.id=json_extract(${invoice}.snapshot,'$.recipient.id') AND c.client_id=${invoice}.client_id
    AND c.active=1 AND c.authorized=1 AND c.portal=1 AND c.email<>'' AND EXISTS(SELECT 1 FROM json_each(c.roles) WHERE value='billing'))`;

export function installmentPlanView(plan: Data, balance: number, today: string) {
  // Apply reductions in the invoice's confirmed balance to the earliest dates first.
  const accepted = plan.status === 'accepted' || Boolean(plan.accepted_at);
  let covered = accepted ? Math.max(0, plan.total_cents - balance) : 0;
  const installments = (JSON.parse(plan.schedule) as Installment[]).map((line, index) => {
    const applied = Math.min(line.amountCents, covered);
    covered -= applied;
    const remainingCents = line.amountCents - applied;
    return { ...line, ordinal: index + 1, remainingCents, missed: plan.status === 'accepted' && remainingCents > 0 && line.dueDate < today };
  });
  return {
    id: String(plan.id), invoiceId: String(plan.invoice_id), status: plan.status as 'offered' | 'accepted' | 'withdrawn' | 'held',
    acceptedAt: (plan.accepted_at ?? null) as string | null, totalCents: Number(plan.total_cents), balanceCents: Math.max(0, balance),
    canAccept: plan.status === 'offered' && balance === plan.total_cents && installments[0].dueDate >= today,
    installments,
  };
}

async function staffInvoice(db: D1Database, actor: Actor, invoiceId: string) {
  invoiceHuman(actor);
  const invoice = await stmt(db, `SELECT i.id,i.client_id,${invoiceBalanceSql('i')} balance_cents,
      json_extract(i.snapshot,'$.recipient.id') contact_id,
      ${billingContactSql('i', "json_extract(i.snapshot,'$.recipient.id')")} billing_contact
    FROM b_invoices i WHERE i.id=? AND ${liveInvoiceSql('i')} AND ${clientAuthority(actor, 'i.client_id')}`, invoiceId).first<Data>();
  insist(invoice, 'Issued invoice not found', 404);
  return invoice;
}

export async function offerInstallments(db: D1Database, actor: Actor, invoiceId: string, body: Data) {
  const invoice = await staffInvoice(db, actor, invoiceId), authority = await invoiceAuthority(db);
  insist(invoice.billing_contact, 'The invoice recipient must be an authorized portal billing contact', 409);
  insist(body.currency === undefined || body.currency === 'USD', 'Installment plans must be recorded in USD');
  insist(Array.isArray(body.installments) && body.installments.length >= 2 && body.installments.length <= 24, 'Choose 2 to 24 installments');
  const today = await firmBillingDay(db);
  const schedule: Installment[] = body.installments.map((line: unknown) => {
    insist(line && typeof line === 'object' && 'dueDate' in line && 'amountCents' in line, 'Each installment needs a due date and an amount');
    insist(typeof line.dueDate === 'string' && Number.isFinite(Date.parse(line.dueDate.trim() + 'T00:00:00Z')), 'Installment due date must be valid');
    return { dueDate: date(line.dueDate, 'Installment due date'), amountCents: integer(line.amountCents, 'Installment amount in USD cents', 1) };
  });
  insist(schedule[0].dueDate >= today && schedule.every((line, index) => index === 0 || line.dueDate > schedule[index - 1].dueDate),
    'Installment dates must be today or later and in increasing order');
  const total = schedule.reduce((sum, line) => sum + line.amountCents, 0);
  insist(total === invoice.balance_cents, 'Installments must add up to the open invoice balance', 409);
  const planId = id(), at = now(), [authorized, done] = invoiceAuthorityGuard(db, authority.revision);
  const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_invoices i WHERE i.id=? AND ${liveInvoiceSql('i')}
    AND ${clientAuthority(actor, 'i.client_id')} AND ${billingContactSql('i', '?')} AND ${invoiceBalanceSql('i')}=?)`, invoiceId, invoice.contact_id, total);
  await atomic(db, actor, billed(db, actor, [check, authorized,
    stmt(db, "INSERT INTO b_invoice_installment_plans(id,invoice_id,contact_id,status,total_cents,schedule,offered_by,offered_at) VALUES(?,?,?,'offered',?,?,?,?)",
      planId, invoiceId, invoice.contact_id, total, JSON.stringify(schedule), actor.email, at),
    audit(db, actor, 'invoice.installments_offered', invoiceId, `Plan ${planId}; ${total} USD cents across ${schedule.length} installments`), done, release,
  ]));
  return { id: planId, status: 'offered' };
}

export async function withdrawInstallments(db: D1Database, actor: Actor, invoiceId: string, planId: string, body: Data) {
  await staffInvoice(db, actor, invoiceId);
  const reason = text(body.reason, 'Reason for ending the plan', 1000);
  const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_invoice_installment_plans p JOIN b_invoices i ON i.id=p.invoice_id
    WHERE p.id=? AND i.id=? AND p.status IN ('offered','accepted') AND ${liveInvoiceSql('i')} AND ${clientAuthority(actor, 'i.client_id')})`, planId, invoiceId);
  await atomic(db, actor, billed(db, actor, [check,
    stmt(db, "UPDATE b_invoice_installment_plans SET status='withdrawn' WHERE id=?", planId),
    audit(db, actor, 'invoice.installments_withdrawn', invoiceId, `Plan ${planId}; ${reason}`), release,
  ]));
  return { id: planId, status: 'withdrawn' };
}

// An invoice can be handed to a reviewer who can read billing. Recording a
// receipt still requires separate financial authority.
const principal = (email: string) => `EXISTS(SELECT 1 FROM oa_operators o WHERE o.email=${email} AND o.role='owner' AND o.status='active')`;
export const planNotificationAuthority = (invoice: string, email: string) => `${invoice}.owner_email=${email} AND ${liveInvoiceSql(invoice)}
  AND (${principal(email)} OR EXISTS(SELECT 1 FROM b_members m JOIN oa_operators o ON o.email=m.email AND o.status='active'
    WHERE m.email=${email} AND m.active=1 AND (m.role='reviewer' OR EXISTS(
      SELECT 1 FROM b_access_delegations d WHERE d.email=m.email AND d.permission='financial_authority'))))
  AND ${clientGrantSql(`${invoice}.client_id`, email, principal(email))}`;

export async function recordInstallmentReceipt(db: D1Database, actor: Actor, invoiceId: string, planId: string, body: Data) {
  const invoice = await staffInvoice(db, actor, invoiceId), authority = await invoiceAuthority(db);
  insist(body.currency === undefined || body.currency === 'USD', 'Installment receipts must be recorded in USD');
  const amount = integer(body.amountCents, 'Received amount in USD cents', 1);
  const reference = text(body.reference, 'External receipt reference', 200), at = now(), creditId = id();
  const reason = 'Receipt for accepted installment plan';
  const [authorized, done] = invoiceAuthorityGuard(db, authority.revision);
  const [check, release] = guard(db, `EXISTS(SELECT 1 FROM b_invoice_installment_plans p JOIN b_invoices i ON i.id=p.invoice_id
    WHERE p.id=? AND i.id=? AND p.status='accepted' AND ${liveInvoiceSql('i')} AND ${clientAuthority(actor, 'i.client_id')} AND ${invoiceBalanceSql('i')}>=?)`,
    planId, invoiceId, amount);
  await atomic(db, actor, billed(db, actor, [check, authorized,
    stmt(db, `INSERT INTO b_invoice_credits(id,client_id,kind,reference,amount_cents,reason,recorded_by,recorded_at,settled_by,settled_at)
      VALUES(?,?,'deposit',?,?,?,?,?,?,?)`, creditId, invoice.client_id, reference, amount, reason, actor.email, at, actor.email, at),
    stmt(db, 'INSERT INTO b_invoice_credit_uses(id,invoice_id,credit_id,amount_cents) VALUES(?,?,?,?)', id(), invoiceId, creditId, amount),
    audit(db, actor, 'invoice.installment_receipt', invoiceId, `Plan ${planId}; deposit ${creditId}; ${amount} USD cents`),
    stmt(db, `INSERT INTO b_notifications(id,to_email,kind,summary,delivery,created_at,invoice_plan_id)
      SELECT ?,i.owner_email,'payment_settled','Installment receipt recorded','in-app only',?,?
      FROM b_invoices i WHERE i.id=? AND ${planNotificationAuthority('i', 'i.owner_email')}`, 'installment-receipt:' + creditId, at, planId, invoiceId),
    done, release,
  ]));
  return { id: creditId };
}

export async function flagMissedInstallments(db: D1Database, at: Date, today: string) {
  const balance = invoiceBalanceSql('i');
  await stmt(db, `INSERT OR IGNORE INTO b_notifications(id,to_email,kind,summary,delivery,created_at,invoice_plan_id)
    SELECT 'installment-missed:'||p.id||':'||line.key||':'||o.id,i.owner_email,'payment_failed','Invoice installment missed','in-app only',?,p.id
    FROM b_invoice_installment_plans p JOIN b_invoices i ON i.id=p.invoice_id
    JOIN oa_operators o ON o.email=i.owner_email JOIN json_each(p.schedule) line
    WHERE p.status='accepted' AND ${balance}>0 AND ${planNotificationAuthority('i', 'i.owner_email')}
      AND json_extract(line.value,'$.dueDate')<?
      AND (SELECT SUM(json_extract(earlier.value,'$.amountCents')) FROM json_each(p.schedule) earlier WHERE earlier.key<=line.key)
        >MAX(0,p.total_cents-(${balance}))`, at.toISOString(), today).run();
}

export async function staffInstallmentPlans(db: D1Database, invoiceId: string, balance: number) {
  const plans = await rows(db, `SELECT p.*,i.owner_email FROM b_invoice_installment_plans p JOIN b_invoices i ON i.id=p.invoice_id
    WHERE i.id=? ORDER BY p.offered_at DESC,p.rowid DESC`, invoiceId);
  if (!plans.length) return [];
  const today = await firmBillingDay(db);
  return plans.map(p => ({ ...installmentPlanView(p, balance, today), ownerEmail: p.owner_email, offeredBy: p.offered_by }));
}
