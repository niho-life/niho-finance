CREATE TYPE "invoice_mail_attempt_status" AS ENUM ('processing', 'failed', 'uncertain', 'succeeded');
CREATE TYPE "invoice_mail_attempt_error" AS ENUM (
  'before_smtp', 'smtp_rejected', 'smtp_unknown', 'record_failed', 'test_transport', 'verified_unsent'
);

ALTER TABLE "invoice"
  ADD COLUMN "mail_attempt_key" TEXT,
  ADD COLUMN "mail_attempt_status" "invoice_mail_attempt_status",
  ADD COLUMN "mail_attempt_started_at" TIMESTAMPTZ(6),
  ADD COLUMN "mail_attempt_error" "invoice_mail_attempt_error",
  ADD CONSTRAINT "invoice_mail_attempt_fields" CHECK (
    ("mail_attempt_key" IS NULL) = ("mail_attempt_status" IS NULL)
    AND ("mail_attempt_started_at" IS NULL) = ("mail_attempt_status" IS NULL)
    AND ("mail_attempt_error" IS NOT NULL) = COALESCE("mail_attempt_status" IN ('failed', 'uncertain'), false)
  );

CREATE OR REPLACE FUNCTION "ledger_invoice_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: invoice % cannot be deleted (void it instead)', OLD."id";
  END IF;

  -- A draft has no number and nothing in the ledger yet: its body is free.
  IF OLD."status" = 'draft' THEN
    RETURN NEW;
  END IF;

  IF OLD."status" = 'void' THEN
    IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
      RAISE EXCEPTION 'ledger guard: invoice % is void and cannot change', OLD."id";
    END IF;
    RETURN NEW;
  END IF;

  IF NEW."status" = 'draft' THEN
    RAISE EXCEPTION 'ledger guard: invoice % was issued and cannot go back to draft', OLD."id";
  END IF;

  IF NEW."status" = 'void' AND OLD."mail_attempt_status" IN ('processing', 'uncertain') THEN
    RAISE EXCEPTION 'ledger guard: invoice % has an unresolved mail attempt', OLD."id";
  END IF;

  -- Deny by default: every column except the state columns must stay as it is.
  IF (to_jsonb(NEW) - 'status' - 'payments' - 'sent_at' - 'sent_to' - 'voided_at' - 'void_reason'
        - 'pdf_document_id' - 'updated_at'
        - 'mail_attempt_key' - 'mail_attempt_status' - 'mail_attempt_started_at' - 'mail_attempt_error')
     IS DISTINCT FROM (to_jsonb(OLD) - 'status' - 'payments' - 'sent_at' - 'sent_to' - 'voided_at'
        - 'void_reason' - 'pdf_document_id' - 'updated_at'
        - 'mail_attempt_key' - 'mail_attempt_status' - 'mail_attempt_started_at' - 'mail_attempt_error') THEN
    RAISE EXCEPTION 'ledger guard: invoice % was issued; its body is immutable (only status, payments, sent_at, sent_to, voided_at, void_reason and pdf_document_id may change)',
      OLD."id";
  END IF;

  IF OLD."pdf_document_id" IS NOT NULL AND NEW."pdf_document_id" IS DISTINCT FROM OLD."pdf_document_id" THEN
    RAISE EXCEPTION 'ledger guard: pdf_document_id of invoice % is already set', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;
