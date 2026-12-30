ALTER TABLE "document" ADD COLUMN "expense_uploader_id" TEXT;

CREATE TYPE "card_receipt_status" AS ENUM ('submitted', 'withdrawn');
CREATE TABLE "card_receipt" (
  "id" TEXT PRIMARY KEY,
  "document_id" TEXT NOT NULL REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "submitter_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "item_id" TEXT NOT NULL REFERENCES "expense_item"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "item_name" TEXT NOT NULL,
  "spent_on" DATE NOT NULL,
  "amount" BIGINT NOT NULL CHECK ("amount" BETWEEN 1 AND 999999999),
  "description" TEXT NOT NULL CHECK (btrim("description") <> ''),
  "tax_rate" TEXT NOT NULL CHECK ("tax_rate" IN ('10','8','none')),
  "registration" TEXT NOT NULL CHECK ("registration" IN ('registered','none','unknown')),
  "registration_number" TEXT CHECK ("registration" = 'registered' OR "registration_number" IS NULL),
  "status" "card_receipt_status" NOT NULL DEFAULT 'submitted',
  "submitted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "withdrawn_at" TIMESTAMPTZ(6),
  CHECK (("status" = 'withdrawn') = ("withdrawn_at" IS NOT NULL))
);
CREATE INDEX "card_receipt_submitter_id_submitted_at_idx" ON "card_receipt"("submitter_id","submitted_at");
CREATE INDEX "card_receipt_document_id_idx" ON "card_receipt"("document_id");
CREATE UNIQUE INDEX "card_receipt_active" ON "card_receipt"("document_id") WHERE "status" = 'submitted';

CREATE TRIGGER "document_id_in_use" AFTER INSERT OR UPDATE OF "document_id" ON "card_receipt"
  FOR EACH ROW EXECUTE FUNCTION "ledger_document_in_use"('document_id');

CREATE FUNCTION "ledger_card_receipt_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'submitted' OR NEW.status <> 'withdrawn'
     OR (to_jsonb(OLD) - 'status' - 'withdrawn_at') IS DISTINCT FROM
        (to_jsonb(NEW) - 'status' - 'withdrawn_at') THEN
    RAISE EXCEPTION 'ledger guard: card receipt can only be withdrawn once';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "card_receipt_guard" BEFORE UPDATE OR DELETE ON "card_receipt"
  FOR EACH ROW EXECUTE FUNCTION "ledger_card_receipt_guard"();
CREATE TRIGGER "card_receipt_reject_truncate" BEFORE TRUNCATE ON "card_receipt"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();
