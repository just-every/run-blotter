CREATE TABLE b_invoice_installment_plans (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES b_invoices(id),
  contact_id TEXT REFERENCES b_client_contacts(id),
  status TEXT NOT NULL CHECK(status IN ('offered','accepted','withdrawn','held')),
  total_cents INTEGER NOT NULL CHECK(total_cents > 0),
  schedule TEXT NOT NULL CHECK(json_valid(schedule)),
  offered_by TEXT NOT NULL,
  offered_at TEXT NOT NULL,
  accepted_at TEXT
);
CREATE UNIQUE INDEX b_invoice_installment_current ON b_invoice_installment_plans(invoice_id)
  WHERE status IN ('offered','accepted');
ALTER TABLE b_notifications ADD COLUMN invoice_plan_id TEXT REFERENCES b_invoice_installment_plans(id);
