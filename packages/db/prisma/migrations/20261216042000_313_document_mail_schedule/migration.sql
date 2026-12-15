CREATE TYPE "document_mail_schedule_status" AS ENUM ('pending', 'processing', 'sent', 'failed', 'canceled');
CREATE TABLE "document_mail_schedule" (
  "id" UUID PRIMARY KEY,
  "invoice_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "receipt_id" TEXT REFERENCES "receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "scheduled_at" TIMESTAMPTZ(6) NOT NULL,
  "scheduled_by" TEXT NOT NULL,
  "status" "document_mail_schedule_status" NOT NULL DEFAULT 'pending',
  "pdf_document_id" TEXT,
  "mail" JSONB NOT NULL,
  "files" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "started_at" TIMESTAMPTZ(6),
  "finished_at" TIMESTAMPTZ(6),
  "failure" TEXT,
  CONSTRAINT "schedule_one_document" CHECK (num_nonnulls("invoice_id", "receipt_id") = 1)
);
CREATE INDEX "document_mail_schedule_status_scheduled_at_idx" ON "document_mail_schedule"("status", "scheduled_at");
CREATE INDEX "document_mail_schedule_invoice_id_idx" ON "document_mail_schedule"("invoice_id");
CREATE INDEX "document_mail_schedule_receipt_id_idx" ON "document_mail_schedule"("receipt_id");
CREATE UNIQUE INDEX "schedule_active_invoice" ON "document_mail_schedule"("invoice_id") WHERE "status" IN ('pending', 'processing');
CREATE UNIQUE INDEX "schedule_active_receipt" ON "document_mail_schedule"("receipt_id") WHERE "status" IN ('pending', 'processing');
