ALTER TABLE "partner"
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "dismissed_duplicate_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "legal_name" TEXT,
  ADD COLUMN "merged_into_id" TEXT,
  ADD COLUMN "recipient_honorific" TEXT,
  ADD COLUMN "withholding_kind" TEXT,
  ADD CONSTRAINT "partner_honorific_check"
    CHECK ("recipient_honorific" IN ('company', 'individual', 'none')),
  ADD CONSTRAINT "partner_withholding_kind_check"
    CHECK ("withholding_kind" IN ('creative', 'professional', 'judicial_scrivener')),
  ADD CONSTRAINT "partner_merge_check"
    CHECK ("merged_into_id" IS NULL OR (NOT "is_active" AND "id" <> "merged_into_id"));

CREATE TABLE "partner_bank_account" (
  "partner_id" TEXT NOT NULL,
  "encrypted" TEXT NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "partner_bank_account_pkey" PRIMARY KEY ("partner_id"),
  CONSTRAINT "partner_bank_account_partner_id_fkey" FOREIGN KEY ("partner_id")
    REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "partner_merged_into_id_idx" ON "partner"("merged_into_id");

ALTER TABLE "partner" ADD CONSTRAINT "partner_merged_into_id_fkey" FOREIGN KEY ("merged_into_id")
  REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
