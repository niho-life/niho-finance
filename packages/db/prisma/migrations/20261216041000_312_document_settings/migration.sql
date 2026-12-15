ALTER TABLE "company" ADD COLUMN "invoice_logo_image" TEXT, ADD COLUMN "document_presets" JSONB;
ALTER TABLE "partner" ADD COLUMN "invoice_cc" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD CONSTRAINT "partner_invoice_cc_limit" CHECK (cardinality("invoice_cc") <= 5);
ALTER TABLE "invoice" ADD COLUMN "delivery_date" DATE, ADD COLUMN "delivery_deadline" DATE,
  ADD COLUMN "delivery_place" TEXT;
ALTER TABLE "receipt" ADD COLUMN "note" TEXT;
CREATE TABLE "document_mail_attachment" (
  "id" TEXT PRIMARY KEY,
  "invoice_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "receipt_id" TEXT REFERENCES "receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "document_id" TEXT NOT NULL REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "filename" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "detached_at" TIMESTAMPTZ(6),
  CONSTRAINT "document_mail_attachment_one_source" CHECK (num_nonnulls("invoice_id", "receipt_id") = 1)
);
CREATE INDEX "document_mail_attachment_invoice_id_idx" ON "document_mail_attachment"("invoice_id");
CREATE INDEX "document_mail_attachment_receipt_id_idx" ON "document_mail_attachment"("receipt_id");
CREATE INDEX "document_mail_attachment_document_id_idx" ON "document_mail_attachment"("document_id");
