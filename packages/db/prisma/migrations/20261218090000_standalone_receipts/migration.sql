ALTER TABLE "receipt"
  ADD COLUMN "standalone" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "recipient_partner_id" TEXT,
  ADD COLUMN "recipient_email" TEXT,
  ADD COLUMN "title" TEXT,
  ADD COLUMN "transaction_date" DATE;

ALTER TABLE "receipt" DROP CONSTRAINT "receipt_one_source";
ALTER TABLE "receipt" ADD CONSTRAINT "receipt_source"
  CHECK (
    ("standalone" AND num_nonnulls("invoice_id", "journal_entry_id") <= 1
      AND "transaction_date" IS NOT NULL
      AND "transaction_date" <= "received_on" AND "received_on" <= "issue_date")
    OR (NOT "standalone" AND num_nonnulls("invoice_id", "journal_entry_id") = 1)
  );
ALTER TABLE "receipt" ADD CONSTRAINT "receipt_recipient_partner_id_fkey"
  FOREIGN KEY ("recipient_partner_id") REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "receipt_recipient_partner_id_idx" ON "receipt"("recipient_partner_id");

CREATE OR REPLACE FUNCTION "ledger_receipt_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  old_body jsonb;
  new_body jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: receipt % cannot be deleted (void it instead)', OLD."id";
  END IF;
  IF OLD."voided_at" IS NOT NULL THEN
    IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
      RAISE EXCEPTION 'ledger guard: receipt % is void and cannot change', OLD."id";
    END IF;
    RETURN NEW;
  END IF;

  old_body := to_jsonb(OLD) - 'voided_at' - 'void_reason' - 'pdf_document_id';
  new_body := to_jsonb(NEW) - 'voided_at' - 'void_reason' - 'pdf_document_id';
  -- A standalone receipt can acquire one source after issue; its printed body stays fixed.
  IF OLD."standalone" AND OLD."invoice_id" IS NULL AND OLD."journal_entry_id" IS NULL
    AND NEW."voided_at" IS NULL AND num_nonnulls(NEW."invoice_id", NEW."journal_entry_id") = 1 THEN
    old_body := old_body - 'invoice_id' - 'journal_entry_id';
    new_body := new_body - 'invoice_id' - 'journal_entry_id';
  END IF;
  IF new_body IS DISTINCT FROM old_body THEN
    RAISE EXCEPTION 'ledger guard: receipt % was issued; its body is immutable', OLD."id";
  END IF;
  IF OLD."pdf_document_id" IS NOT NULL AND NEW."pdf_document_id" IS DISTINCT FROM OLD."pdf_document_id" THEN
    RAISE EXCEPTION 'ledger guard: pdf_document_id of receipt % is already set', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
