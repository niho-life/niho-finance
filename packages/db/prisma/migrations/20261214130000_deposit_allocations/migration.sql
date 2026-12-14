-- A residual deposit can be allocated to the same manual trade again.
-- The trade/statement locks and the expected remaining amount guard retries.
DROP INDEX "manual_open_trade_settlement_active_statement_key";

CREATE TABLE "deposit_allocation" (
    "journal_entry_id" TEXT NOT NULL,
    "statement_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL CHECK ("amount" > 0),
    "fee" BIGINT NOT NULL DEFAULT 0 CHECK ("fee" >= 0),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(6),
    CONSTRAINT "deposit_allocation_pkey" PRIMARY KEY ("journal_entry_id")
);

CREATE INDEX "deposit_allocation_statement_idx"
    ON "deposit_allocation" ("statement_id", "cancelled_at");
CREATE INDEX "deposit_allocation_group_idx"
    ON "deposit_allocation" ("group_id");
ALTER TABLE "deposit_allocation"
    ADD CONSTRAINT "deposit_allocation_journal_entry_id_fkey"
    FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "deposit_allocation"
    ADD CONSTRAINT "deposit_allocation_statement_id_fkey"
    FOREIGN KEY ("statement_id") REFERENCES "wallet_transaction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
