-- CreateEnum
CREATE TYPE "manual_open_trade_direction" AS ENUM ('receivable', 'payable');

-- CreateTable
CREATE TABLE "manual_open_trade" (
    "id" TEXT NOT NULL,
    "direction" "manual_open_trade_direction" NOT NULL,
    "journal_entry_id" TEXT NOT NULL,
    "partner_id" TEXT NOT NULL,
    "due_date" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "balance" BIGINT NOT NULL,
    "cancel_entry_id" TEXT,

    CONSTRAINT "manual_open_trade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "manual_open_trade_settlement" (
    "id" TEXT NOT NULL,
    "trade_id" TEXT NOT NULL,
    "journal_entry_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "statement_line_id" TEXT,
    "reversal_entry_id" TEXT,

    CONSTRAINT "manual_open_trade_settlement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "manual_open_trade_journal_entry_id_key" ON "manual_open_trade"("journal_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "manual_open_trade_cancel_entry_id_key" ON "manual_open_trade"("cancel_entry_id");

-- CreateIndex
CREATE INDEX "manual_open_trade_direction_due_date_idx" ON "manual_open_trade"("direction", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "manual_open_trade_settlement_journal_entry_id_key" ON "manual_open_trade_settlement"("journal_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "manual_open_trade_settlement_reversal_entry_id_key" ON "manual_open_trade_settlement"("reversal_entry_id");

-- CreateIndex
CREATE INDEX "manual_open_trade_settlement_trade_id_idx" ON "manual_open_trade_settlement"("trade_id");

-- CreateIndex
CREATE INDEX "manual_open_trade_settlement_statement_line_id_idx" ON "manual_open_trade_settlement"("statement_line_id");

-- AddForeignKey
ALTER TABLE "manual_open_trade" ADD CONSTRAINT "manual_open_trade_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manual_open_trade" ADD CONSTRAINT "manual_open_trade_partner_id_fkey" FOREIGN KEY ("partner_id") REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manual_open_trade" ADD CONSTRAINT "manual_open_trade_cancel_entry_id_fkey" FOREIGN KEY ("cancel_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manual_open_trade_settlement" ADD CONSTRAINT "manual_open_trade_settlement_trade_id_fkey" FOREIGN KEY ("trade_id") REFERENCES "manual_open_trade"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manual_open_trade_settlement" ADD CONSTRAINT "manual_open_trade_settlement_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manual_open_trade_settlement" ADD CONSTRAINT "manual_open_trade_settlement_statement_line_id_fkey" FOREIGN KEY ("statement_line_id") REFERENCES "wallet_transaction"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "manual_open_trade_settlement" ADD CONSTRAINT "manual_open_trade_settlement_reversal_entry_id_fkey" FOREIGN KEY ("reversal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- A trade starts positive and remains between zero and its original balance.
ALTER TABLE "manual_open_trade"
  ADD CONSTRAINT "manual_open_trade_amount_check" CHECK ("amount" > 0 AND "balance" BETWEEN 0 AND "amount"),
  ADD CONSTRAINT "manual_open_trade_cancel_balance_check" CHECK ("cancel_entry_id" IS NULL OR "balance" = 0);

ALTER TABLE "manual_open_trade_settlement"
  ADD CONSTRAINT "manual_open_trade_settlement_amount_check" CHECK ("amount" > 0);

-- The same line cannot be allocated twice to an outstanding trade.
CREATE UNIQUE INDEX "manual_open_trade_settlement_active_statement_key"
  ON "manual_open_trade_settlement" ("statement_line_id", "trade_id")
  WHERE "statement_line_id" IS NOT NULL AND "reversal_entry_id" IS NULL;
