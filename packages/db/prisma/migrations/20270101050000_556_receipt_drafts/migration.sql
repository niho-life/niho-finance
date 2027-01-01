CREATE TABLE "api_receipt_draft" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "body" JSONB NOT NULL,
  "issue_date" DATE NOT NULL,
  "partner_id" TEXT NOT NULL,
  "issued_at" TIMESTAMPTZ(6)
);

CREATE INDEX "api_receipt_draft_issue_date_id_idx" ON "api_receipt_draft" ("issue_date", "id");
CREATE INDEX "api_receipt_draft_partner_id_idx" ON "api_receipt_draft" ("partner_id");
CREATE INDEX "invoice_issue_date_id_idx" ON "invoice" ("issue_date", "id");
CREATE INDEX "receipt_issue_date_id_idx" ON "receipt" ("issue_date", "id");
CREATE INDEX "journal_entry_entry_date_no_id_idx" ON "journal_entry" ("entry_date", "no", "id");
