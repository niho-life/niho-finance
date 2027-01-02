CREATE TABLE "expense_schedule" (
  "id" TEXT PRIMARY KEY,
  "payment_line_id" TEXT NOT NULL REFERENCES "journal_line"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "original_line_id" TEXT REFERENCES "journal_line"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "start_month" DATE NOT NULL CHECK (EXTRACT(DAY FROM "start_month") = 1),
  "months" INTEGER NOT NULL CHECK ("months" BETWEEN 2 AND 120),
  "account_id" TEXT NOT NULL REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "sub_account_id" TEXT REFERENCES "sub_account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "asset_account_id" TEXT NOT NULL REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "tax_category_code" TEXT NOT NULL REFERENCES "tax_category"("code") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "segment_id" TEXT NOT NULL REFERENCES "segment"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "partner_id" TEXT REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "tax_timing" TEXT NOT NULL CHECK ("tax_timing" IN ('monthly', 'at_payment')),
  "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'completed', 'cancelled'))
);
CREATE UNIQUE INDEX "expense_schedule_payment_line_id_key" ON "expense_schedule" ("payment_line_id");
CREATE UNIQUE INDEX "expense_schedule_original_line_id_key" ON "expense_schedule" ("original_line_id");

CREATE TABLE "expense_schedule_posting" (
  "schedule_id" TEXT NOT NULL REFERENCES "expense_schedule"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "journal_entry_id" TEXT NOT NULL REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('monthly', 'transfer', 'refund', 'expense')),
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  "long_amount" BIGINT NOT NULL CHECK ("long_amount" BETWEEN 0 AND "amount"),
  PRIMARY KEY ("schedule_id", "journal_entry_id")
);
CREATE INDEX "expense_schedule_posting_journal_entry_id_idx" ON "expense_schedule_posting" ("journal_entry_id");
