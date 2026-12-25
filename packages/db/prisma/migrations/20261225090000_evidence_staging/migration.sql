-- 仮置きと取り消し (13-documents §4.2).
--
-- 1. document.staging / discarded_at. Rows that exist stay null (already in the evidence bucket).
-- 2. ledger_document_guard (from *_documents) is replaced: its checks stay as they were, and it also
--    allows only the steps of 13 §4.2, moves a photo to `keeping` when a column of its own says that
--    it is used, and freezes a cancelled document. It runs on INSERT too.
-- 3. ledger_document_in_use: every table that uses a document moves it from `staged` to `keeping` in
--    the same transaction, and refuses a cancelled one. A new foreign key to document needs this
--    trigger too (test/document-staging.db.test.ts compares the two lists).

CREATE TYPE "document_staging" AS ENUM ('staged', 'keeping', 'discarding');

ALTER TABLE "document"
  ADD COLUMN "staging" "document_staging",
  ADD COLUMN "discarded_at" TIMESTAMPTZ(6);

CREATE INDEX "document_staging_open_idx" ON "document"("staging") WHERE "staging" IS NOT NULL;

-- The columns are DOCUMENT_CONTENT_FIELDS (src/document-content.ts).
ALTER TABLE "document" ADD CONSTRAINT "document_discarded_empty" CHECK (
  "discarded_at" IS NULL OR (
    "status" = 'voided' AND num_nonnulls(
      "original_name", "thumbnail", "txn_date", "amount", "partner_id", "partner_name",
      "invoice_registration_number", "extraction", "evidence_disposition", "evidence_issuer_key",
      "evidence_number", "evidence_reference", "evidence_issuer_name", "split_suggestion", "note"
    ) = 0
  )
);

-- `discarding`: cancelled, and the photo is still there to delete.
ALTER TABLE "document" ADD CONSTRAINT "document_staging_discarded" CHECK (
  CASE WHEN "discarded_at" IS NULL
    THEN "staging" IS DISTINCT FROM 'discarding'
    ELSE "staging" IS NULL OR "staging" = 'discarding'
  END
);

CREATE OR REPLACE FUNCTION "ledger_document_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: document % cannot be deleted (void it instead)', OLD."id";
  END IF;
  -- Used by its own columns (or voided, or only sent along with a mail): the photo has to be kept.
  IF NEW."staging" = 'staged' AND (
       NEW."status" <> 'inbox'
       OR NEW."mail_attachment_only"
       OR num_nonnulls(
            NEW."supersedes_id", NEW."split_parent_id", NEW."related_evidence_id",
            NEW."payable_entry_id", NEW."payable_due_date", NEW."payable_wallet_id"
          ) > 0
     ) THEN
    NEW."staging" := 'keeping';
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF OLD."discarded_at" IS NOT NULL
     AND to_jsonb(NEW) - 'staging' - 'updated_at'
         IS DISTINCT FROM to_jsonb(OLD) - 'staging' - 'updated_at' THEN
    RAISE EXCEPTION 'ledger guard: document % is discarded and cannot change', OLD."id";
  END IF;
  IF NEW."staging" IS DISTINCT FROM OLD."staging"
     AND (COALESCE(OLD."staging"::text, 'kept'), COALESCE(NEW."staging"::text, 'kept')) NOT IN (
       ('staged', 'keeping'), ('staged', 'discarding'), ('keeping', 'kept'), ('discarding', 'kept')
     ) THEN
    RAISE EXCEPTION 'ledger guard: staging of document % cannot change from % to %',
      OLD."id", COALESCE(OLD."staging"::text, 'null'), COALESCE(NEW."staging"::text, 'null');
  END IF;
  IF OLD."discarded_at" IS NULL AND NEW."discarded_at" IS NOT NULL
     AND OLD."staging" IS DISTINCT FROM 'staged' THEN
    RAISE EXCEPTION 'ledger guard: document % is in use or kept and cannot be discarded', OLD."id";
  END IF;
  IF NEW."storage_key" IS DISTINCT FROM OLD."storage_key"
     OR NEW."sha256" IS DISTINCT FROM OLD."sha256"
     OR NEW."byte_size" IS DISTINCT FROM OLD."byte_size"
     OR NEW."mime" IS DISTINCT FROM OLD."mime" THEN
    RAISE EXCEPTION 'ledger guard: storage_key, sha256, byte_size and mime of document % cannot change', OLD."id";
  END IF;
  IF OLD."status" = 'voided' AND NEW."status" <> 'voided' THEN
    RAISE EXCEPTION 'ledger guard: document % is voided and cannot be restored (replace it instead)', OLD."id";
  END IF;
  IF OLD."voided_at" IS NOT NULL AND NEW."voided_at" IS DISTINCT FROM OLD."voided_at" THEN
    RAISE EXCEPTION 'ledger guard: voided_at of document % is already set', OLD."id";
  END IF;
  IF OLD."void_reason" IS NOT NULL AND NEW."void_reason" IS DISTINCT FROM OLD."void_reason" THEN
    RAISE EXCEPTION 'ledger guard: void_reason of document % is already set', OLD."id";
  END IF;
  IF OLD."supersedes_id" IS NOT NULL AND NEW."supersedes_id" IS DISTINCT FROM OLD."supersedes_id" THEN
    RAISE EXCEPTION 'ledger guard: supersedes_id of document % is already set', OLD."id";
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER "document_guard" ON "document";
CREATE TRIGGER "document_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "document"
  FOR EACH ROW EXECUTE FUNCTION "ledger_document_guard"();

-- TG_ARGV[0]: the column that points at the document. The UPDATE comes first: it waits for a cancel
-- that is under way, so the check after it sees the result. A cancel that comes later waits for this
-- transaction and finds `keeping`.
CREATE FUNCTION "ledger_document_in_use"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  used_id TEXT;
BEGIN
  EXECUTE format('SELECT ($1).%I', TG_ARGV[0]) INTO used_id USING NEW;
  IF used_id IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE "document" SET "staging" = 'keeping' WHERE "id" = used_id AND "staging" = 'staged';
  IF EXISTS (SELECT 1 FROM "document" WHERE "id" = used_id AND "discarded_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'ledger guard: document % is discarded and cannot be used by %', used_id, TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END;
$$;

DO $$
DECLARE
  used RECORD;
BEGIN
  FOR used IN
    SELECT * FROM (VALUES
      ('contract_installment', 'payable_document_id'),
      ('contract_notice', 'document_id'),
      ('document', 'related_evidence_id'),
      ('document', 'split_parent_id'),
      ('document', 'supersedes_id'),
      ('document_email', 'document_id'),
      ('document_email_attachment', 'document_id'),
      ('document_link', 'document_id'),
      ('document_mail_attachment', 'document_id'),
      ('expense_claim', 'document_id'),
      ('expense_draft_evidence', 'document_id'),
      ('expense_wait', 'document_id'),
      ('import_batch', 'document_id'),
      ('invoice', 'pdf_document_id'),
      ('payment_request', 'document_id'),
      ('receipt', 'pdf_document_id'),
      ('service_contract', 'contract_document_id')
    ) AS t("table_name", "column_name")
  LOOP
    EXECUTE format(
      'CREATE TRIGGER %I AFTER INSERT OR UPDATE OF %I ON %I FOR EACH ROW EXECUTE FUNCTION "ledger_document_in_use"(%L)',
      used."column_name" || '_in_use', used."column_name", used."table_name", used."column_name"
    );
  END LOOP;
END;
$$;
