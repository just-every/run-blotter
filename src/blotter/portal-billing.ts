// Current billing read model for the authenticated contact. This never reconciles
// with a provider or grants collection authority; it reads retained native outcomes.
import { invoiceNumber } from './invoices-pdf';
import { invoiceBalanceSql } from './invoices-sources';
import { billingContactSql, firmBillingDay, installmentPlanView, liveInvoiceSql } from './invoice-installments';
import { liveGrantSql } from './portal-accounts';
import { Fault, guard, id, insist, now, stmt, type Data } from './model';
import type { Client } from './portal-session';

/** The invoice recipient frozen at issue is the scope for both statement and history. */
export const contactInvoicesSql = `i.client_id=? AND i.status='issued' AND i.erased_at IS NULL AND json_extract(i.snapshot,'$.recipient.id')=?`;

export async function portalBilling(db: D1Database, client: Client, clientId: string, contactId: string) {
  const at = now(), today = await firmBillingDay(db);
  // A D1 batch reads one consistent balance and payment view and attributes the read.
  // Only selected fields cross this door: no provider references or private failure details.
  const [issued, observed, plans] = await db.batch([
    stmt(db, `SELECT i.id,i.number,i.title,i.issue_date,i.due_date,i.currency,i.total_cents,i.subtotal_cents+i.tax_cents gross_cents,
      COALESCE((SELECT sum(u.amount_cents) FROM b_invoice_credit_uses u WHERE u.invoice_id=i.id),0) credits_cents,
      COALESCE((SELECT sum(w.amount_cents) FROM b_invoice_writeoffs w WHERE w.invoice_id=i.id),0) written_off_cents,
      COALESCE((SELECT sum(p.net_cents) FROM b_provider_payments p WHERE p.invoice_id=i.id),0) paid_cents,
      ${invoiceBalanceSql('i')} balance_cents FROM b_invoices i WHERE ${contactInvoicesSql} ORDER BY i.due_date,i.number`, clientId, contactId),
    stmt(db, `SELECT p.id,p.invoice_id,i.number,i.currency,p.amount_cents,p.refunded_cents,p.net_cents,p.state,p.kind,p.restored,o.observed_at
      FROM b_provider_payments p JOIN b_invoices i ON i.id=p.invoice_id AND i.client_id=p.client_id
      LEFT JOIN b_payment_observations o ON o.id=(SELECT x.id FROM b_payment_observations x WHERE x.payment_id=p.id ORDER BY x.observed_at DESC,x.rowid DESC LIMIT 1)
      WHERE ${contactInvoicesSql} ORDER BY p.created_at DESC,p.id`, clientId, contactId),
    stmt(db, `SELECT p.*,${invoiceBalanceSql('i')} balance_cents FROM b_invoice_installment_plans p JOIN b_invoices i ON i.id=p.invoice_id
      WHERE ${contactInvoicesSql} AND ${billingContactSql('i', 'p.contact_id')} AND p.status IN ('offered','accepted','held')
      AND EXISTS(SELECT 1 FROM b_portal_grants g WHERE g.account_id=? AND g.contact_id=p.contact_id AND g.client_id=i.client_id AND ${liveGrantSql('g')})
      ORDER BY p.offered_at DESC,p.rowid DESC`, clientId, contactId, client.accountId),
    stmt(db, 'INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,?,?)',
      id(), `client portal (${client.email})`, 'portal.billing_read', clientId, `contact ${contactId}; current recorded statement and payment history`, at),
  ]);
  const invoices = (issued.results as Data[]).map(i => ({ id: i.id, number: invoiceNumber(i.number), title: i.title, issueDate: i.issue_date, dueDate: i.due_date, currency: i.currency,
    totalCents: Number(i.gross_cents), documentTotalCents: Number(i.total_cents), creditsAppliedCents: Number(i.credits_cents), writtenOffCents: Number(i.written_off_cents), paidCents: Number(i.paid_cents), balanceCents: Number(i.balance_cents) }));
  const payments = (observed.results as Data[]).map(p => ({ id: p.id, invoiceId: p.invoice_id, invoiceNumber: invoiceNumber(p.number), currency: p.currency,
    kind: ['card', 'us_bank_account'].includes(p.kind) ? p.kind : null, state: p.state, amountCents: Number(p.amount_cents), refundedCents: Number(p.refunded_cents), netCents: Number(p.net_cents),
    lastObservedAt: p.observed_at ?? null, historical: Boolean(p.restored) }));
  const sum = (field: keyof typeof invoices[number]) => invoices.reduce((n, i) => n + Number(i[field]), 0);
  const installmentPlans = (plans.results as Data[]).map(p => installmentPlanView(p, p.balance_cents, today));
  return { asOf: at, currency: 'USD', invoices, payments, ...(installmentPlans.length ? { installmentPlans } : {}),
    totals: { invoicedCents: sum('totalCents'), creditsAppliedCents: sum('creditsAppliedCents'),
    writtenOffCents: sum('writtenOffCents'), paidCents: sum('paidCents'), openCents: sum('balanceCents') } };
}


// This write has no staff actor. The checked portal session, grant, exact offer
// and invoice balance are rechecked together with the acceptance and audit.
export async function acceptInstallmentPlan(db: D1Database, client: Client, clientId: string, planId: string) {
  const target = `FROM b_invoice_installment_plans p JOIN b_invoices i ON i.id=p.invoice_id
    JOIN b_portal_grants g ON g.contact_id=p.contact_id AND g.client_id=i.client_id
    WHERE p.id=? AND i.client_id=? AND g.account_id=? AND ${liveInvoiceSql('i')}
      AND ${liveGrantSql('g')} AND ${billingContactSql('i', 'p.contact_id')}`;
  const params = [planId, clientId, client.accountId];
  const plan = await stmt(db, `SELECT p.*,${invoiceBalanceSql('i')} balance_cents ${target}`, ...params).first<Data>();
  insist(plan, 'Not found', 404);
  const today = await firmBillingDay(db), at = now();
  insist(installmentPlanView(plan, plan.balance_cents, today).canAccept, 'This installment offer is no longer available. Ask the practice for a current schedule.', 409);
  const [check, release] = guard(db, `EXISTS(SELECT 1 ${target} AND p.status='offered' AND p.total_cents=(${invoiceBalanceSql('i')})
    AND json_extract(p.schedule,'$[0].dueDate')>=?)
    AND EXISTS(SELECT 1 FROM b_portal_sessions s JOIN b_portal_accounts a ON a.id=s.account_id
      WHERE s.id=? AND a.id=? AND s.revoked_at IS NULL AND s.expires_at>? AND a.status='active' AND s.recovered=0
        AND ((a.totp_confirmed_at IS NOT NULL AND s.verified_at IS NOT NULL)
          OR (a.totp_confirmed_at IS NULL AND (SELECT mfa_required FROM b_portal_policy WHERE id=1)=0)))`,
    ...params, today, client.sessionId, client.accountId, at);
  try {
    await db.batch([check, stmt(db, "UPDATE b_invoice_installment_plans SET status='accepted',accepted_at=? WHERE id=?", at, planId),
      stmt(db, 'INSERT INTO b_audit(id,actor,action,object_id,detail,at) VALUES(?,?,?,?,?,?)', id(), `client portal contact ${plan.contact_id}`,
        'invoice.installments_accepted', plan.invoice_id, `Plan ${planId}; ${plan.total_cents} USD cents`, at), release]);
  } catch (error) {
    if (/constraint|b_guard/i.test(String(error))) throw new Fault('This installment offer is no longer available. Refresh and try again.', 409);
    throw error;
  }
  return { id: planId, status: 'accepted', acceptedAt: at };
}
