ALTER TABLE "receipt" ALTER COLUMN "invoice_id" DROP NOT NULL;
ALTER TABLE "receipt" ADD COLUMN "journal_entry_id" TEXT;
ALTER TABLE "receipt" ADD CONSTRAINT "receipt_one_source"
  CHECK (num_nonnulls("invoice_id", "journal_entry_id") = 1);
ALTER TABLE "receipt" ADD CONSTRAINT "receipt_journal_entry_id_fkey"
  FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "receipt_journal_entry_id_idx" ON "receipt"("journal_entry_id");
CREATE UNIQUE INDEX "receipt_entry_in_force_key" ON "receipt"("journal_entry_id")
  WHERE "journal_entry_id" IS NOT NULL AND "voided_at" IS NULL;
