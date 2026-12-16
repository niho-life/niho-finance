CREATE TABLE "payroll_payout" (
  "id" TEXT PRIMARY KEY,
  "source_kind" TEXT NOT NULL CHECK ("source_kind" IN ('monthly', 'bonus', 'year_end')),
  "source_id" TEXT NOT NULL,
  "employee_ids" JSONB NOT NULL,
  "year_end_refund_employee_ids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "statement_line_id" TEXT NOT NULL UNIQUE REFERENCES "wallet_transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "journal_entry_id" TEXT NOT NULL REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "voided_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "payroll_payout_source_kind_source_id_idx" ON "payroll_payout" ("source_kind", "source_id");
