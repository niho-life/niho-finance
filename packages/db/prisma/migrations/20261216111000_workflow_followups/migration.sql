CREATE TABLE "monthly_wallet_balance" (
  "wallet_id" TEXT NOT NULL REFERENCES "wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "month_end" DATE NOT NULL,
  "amount" BIGINT NOT NULL,
  "actor" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  PRIMARY KEY ("wallet_id", "month_end")
);

ALTER TYPE "notification_kind" ADD VALUE 'expense_payment_cancelled';
ALTER TABLE "notification" ADD COLUMN "detail" TEXT;

ALTER TABLE "employee_profile"
  ADD COLUMN "change_request_id" TEXT,
  ADD COLUMN "change_encrypted" TEXT;
CREATE UNIQUE INDEX "employee_profile_change_request_id_key" ON "employee_profile" ("change_request_id");

CREATE TABLE "payroll_edit_draft" (
  "pay_month" TEXT PRIMARY KEY,
  "input" JSONB NOT NULL,
  "revision" INTEGER NOT NULL
);


CREATE TABLE "expense_draft_evidence" (
  "report_id" TEXT NOT NULL REFERENCES "expense_report"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "document_id" TEXT NOT NULL REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY ("report_id", "document_id")
);
CREATE INDEX "expense_draft_evidence_document_id_idx" ON "expense_draft_evidence" ("document_id");

INSERT INTO "expense_draft_evidence" ("report_id", "document_id")
SELECT DISTINCT r.id, d.id
FROM "expense_report" AS r
CROSS JOIN LATERAL jsonb_array_elements(r."lines") AS line
JOIN "document" AS d ON d.id = line->>'documentId'
WHERE r.status IN ('draft', 'returned', 'pending') AND d.status <> 'voided';
