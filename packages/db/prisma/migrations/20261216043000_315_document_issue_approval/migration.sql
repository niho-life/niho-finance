ALTER TABLE "company" ADD COLUMN "document_approval_types" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TYPE "notification_kind" ADD VALUE 'document_approval_requested';
ALTER TYPE "notification_kind" ADD VALUE 'document_approval_returned';
ALTER TYPE "notification_kind" ADD VALUE 'document_approval_completed';
CREATE TYPE "document_issue_approval_status" AS ENUM ('draft', 'pending', 'returned', 'approved');
CREATE TABLE "document_issue_approval" (
  "id" TEXT PRIMARY KEY,
  "doc_type" TEXT NOT NULL,
  "invoice_id" TEXT UNIQUE REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "source_invoice_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "journal_entry_id" TEXT REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "issued_receipt_id" TEXT UNIQUE REFERENCES "receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "requested_by_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "approver_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "status" "document_issue_approval_status" NOT NULL DEFAULT 'draft',
  "revision" INTEGER NOT NULL DEFAULT 0,
  "receipt_draft" JSONB,
  "reason" TEXT,
  "title" TEXT NOT NULL,
  "issue_date" DATE NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "document_approval_one_source" CHECK (num_nonnulls("invoice_id", "source_invoice_id", "journal_entry_id") = 1),
  CONSTRAINT "document_approval_no_self_review" CHECK ("requested_by_id" <> "approver_id")
);
CREATE INDEX "document_issue_approval_requested_by_id_updated_at_idx" ON "document_issue_approval"("requested_by_id", "updated_at");
CREATE INDEX "document_issue_approval_approver_id_status_idx" ON "document_issue_approval"("approver_id", "status");
CREATE INDEX "document_issue_approval_source_invoice_id_idx" ON "document_issue_approval"("source_invoice_id");
CREATE INDEX "document_issue_approval_journal_entry_id_idx" ON "document_issue_approval"("journal_entry_id");
CREATE UNIQUE INDEX "document_approval_pending_receipt_invoice"
  ON "document_issue_approval"("source_invoice_id") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "document_approval_pending_receipt_sale"
  ON "document_issue_approval"("journal_entry_id") WHERE "status" = 'pending';
