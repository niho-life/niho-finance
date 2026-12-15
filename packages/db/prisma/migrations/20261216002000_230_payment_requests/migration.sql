CREATE TABLE "payment_request" (
  "id" TEXT PRIMARY KEY,
  "claimant_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "approver_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "partner_id" TEXT REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "segment_id" TEXT REFERENCES "segment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "account_id" TEXT REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "document_id" TEXT NOT NULL REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "registration_entry_id" TEXT REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "invoice_number" TEXT,
  "invoice_date" DATE,
  "due_date" DATE,
  "tax_category_code" TEXT,
  "description" TEXT NOT NULL DEFAULT '',
  "amount" BIGINT CHECK ("amount" > 0),
  "status" "expense_report_status" NOT NULL DEFAULT 'draft',
  "submitted_at" TIMESTAMPTZ(6),
  "history" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL
);

CREATE INDEX "payment_request_document_id_status_idx" ON "payment_request"("document_id", "status");
CREATE INDEX "payment_request_partner_id_invoice_number_idx" ON "payment_request"("partner_id", "invoice_number");
CREATE INDEX "payment_request_claimant_id_updated_at_idx" ON "payment_request"("claimant_id", "updated_at");
CREATE INDEX "payment_request_approver_id_status_idx" ON "payment_request"("approver_id", "status");
