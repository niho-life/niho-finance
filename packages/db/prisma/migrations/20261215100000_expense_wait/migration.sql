-- A company expense paid from a bank/card wallet, but not yet matched to its imported statement.
-- Waiting records are drafts only: they do not create an entry or a payable.
CREATE TYPE "expense_wait_status" AS ENUM ('waiting', 'matched', 'cancelled');

CREATE TABLE "expense_wait" (
  "id" TEXT NOT NULL,
  "request_id" TEXT NOT NULL,
  "wallet_id" TEXT NOT NULL,
  "spent_on" DATE NOT NULL,
  "amount" BIGINT NOT NULL,
  "partner_id" TEXT,
  "partner_name" TEXT,
  "description" TEXT NOT NULL,
  "form_data" JSONB NOT NULL,
  "document_id" TEXT,
  "status" "expense_wait_status" NOT NULL DEFAULT 'waiting',
  "wallet_transaction_id" TEXT,
  "journal_entry_id" TEXT,
  "matched_at" TIMESTAMPTZ(6),
  "cancelled_at" TIMESTAMPTZ(6),
  "cancel_reason" TEXT,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "expense_wait_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "expense_wait_amount_positive" CHECK ("amount" > 0),
  CONSTRAINT "expense_wait_description_present" CHECK (btrim("description") <> ''),
  CONSTRAINT "expense_wait_partner_name_present" CHECK ("partner_name" IS NULL OR btrim("partner_name") <> ''),
  CONSTRAINT "expense_wait_state_fields" CHECK (
    ("status" = 'waiting' AND "wallet_transaction_id" IS NULL AND "journal_entry_id" IS NULL
      AND "matched_at" IS NULL AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL)
    OR ("status" = 'matched' AND "wallet_transaction_id" IS NOT NULL AND "journal_entry_id" IS NOT NULL
      AND "matched_at" IS NOT NULL AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL)
    OR ("status" = 'cancelled' AND "wallet_transaction_id" IS NULL AND "journal_entry_id" IS NULL
      AND "matched_at" IS NULL AND "cancelled_at" IS NOT NULL
      AND "cancel_reason" IS NOT NULL AND btrim("cancel_reason") <> '')
  )
);

CREATE UNIQUE INDEX "expense_wait_request_id_key" ON "expense_wait"("request_id");
CREATE UNIQUE INDEX "expense_wait_document_id_active_key" ON "expense_wait"("document_id")
  WHERE "document_id" IS NOT NULL AND "status" IN ('waiting', 'matched');
CREATE UNIQUE INDEX "expense_wait_wallet_transaction_id_key" ON "expense_wait"("wallet_transaction_id");
CREATE UNIQUE INDEX "expense_wait_journal_entry_id_key" ON "expense_wait"("journal_entry_id");
CREATE INDEX "expense_wait_status_wallet_id_spent_on_idx" ON "expense_wait"("status", "wallet_id", "spent_on");
CREATE INDEX "expense_wait_document_id_idx" ON "expense_wait"("document_id");

ALTER TABLE "expense_wait" ADD CONSTRAINT "expense_wait_wallet_id_fkey"
  FOREIGN KEY ("wallet_id") REFERENCES "wallet"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "expense_wait" ADD CONSTRAINT "expense_wait_partner_id_fkey"
  FOREIGN KEY ("partner_id") REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "expense_wait" ADD CONSTRAINT "expense_wait_document_id_fkey"
  FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "expense_wait" ADD CONSTRAINT "expense_wait_wallet_transaction_id_fkey"
  FOREIGN KEY ("wallet_transaction_id") REFERENCES "wallet_transaction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "expense_wait" ADD CONSTRAINT "expense_wait_journal_entry_id_fkey"
  FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE FUNCTION "ledger_expense_wait_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: expense_wait % cannot be deleted (cancel it instead)', OLD."id";
  END IF;

  IF OLD."status" = 'cancelled' THEN
    RAISE EXCEPTION 'ledger guard: cancelled expense_wait % cannot change', OLD."id";
  END IF;

  IF OLD."status" = 'matched' THEN
    IF NEW."status" = 'waiting'
      AND NEW."wallet_transaction_id" IS NULL AND NEW."journal_entry_id" IS NULL AND NEW."matched_at" IS NULL
      AND NEW."cancelled_at" IS NULL AND NEW."cancel_reason" IS NULL
      AND (to_jsonb(NEW) - ARRAY['status', 'wallet_transaction_id', 'journal_entry_id', 'matched_at', 'updated_at'])
        = (to_jsonb(OLD) - ARRAY['status', 'wallet_transaction_id', 'journal_entry_id', 'matched_at', 'updated_at']) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'ledger guard: matched expense_wait % can only be reopened with its statement and entry detached', OLD."id";
  END IF;

  IF OLD."status" = 'waiting' AND NEW."status" NOT IN ('waiting', 'matched', 'cancelled') THEN
    RAISE EXCEPTION 'ledger guard: invalid expense_wait state change % to %', OLD."status", NEW."status";
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER "expense_wait_guard"
  BEFORE UPDATE OR DELETE ON "expense_wait"
  FOR EACH ROW EXECUTE FUNCTION "ledger_expense_wait_guard"();

CREATE FUNCTION "ledger_expense_wait_reject_truncate"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger guard: expense_wait cannot be truncated';
END;
$$;

CREATE TRIGGER "expense_wait_reject_truncate"
  BEFORE TRUNCATE ON "expense_wait"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_expense_wait_reject_truncate"();
