ALTER TABLE "document"
  ADD COLUMN "evidence_issuer_name" TEXT,
  ADD COLUMN "evidence_numbers_edited" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "external_document_number" (
  "entry_id" TEXT NOT NULL REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "partner_id" TEXT,
  "issuer_key" TEXT NOT NULL,
  "number" TEXT NOT NULL,
  "reference" TEXT,
  "amount" BIGINT NOT NULL,
  "payable" BOOLEAN NOT NULL,
  "voided_at" TIMESTAMPTZ(6),
  CONSTRAINT "external_document_number_pkey" PRIMARY KEY ("entry_id")
);
CREATE INDEX "external_document_number_issuer_key_number_idx"
  ON "external_document_number"("issuer_key", "number");
CREATE INDEX "external_document_number_issuer_key_reference_idx"
  ON "external_document_number"("issuer_key", "reference");
CREATE UNIQUE INDEX "external_document_number_open_payable_key"
  ON "external_document_number"("partner_id", "number")
  WHERE "payable" AND "voided_at" IS NULL AND "partner_id" IS NOT NULL;
