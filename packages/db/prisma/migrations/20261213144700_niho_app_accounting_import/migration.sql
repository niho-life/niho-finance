ALTER TABLE "wallet_transaction"
  ADD COLUMN "niho_app_category_key" TEXT,
  ADD COLUMN "niho_app_category_name" TEXT;

CREATE TABLE "niho_app_accounting_spot" (
    "spot_id" TEXT NOT NULL,
    "checkpoint" TEXT,
    "sync_generation" INTEGER NOT NULL DEFAULT 0,
    "continuation" TEXT,
    CONSTRAINT "niho_app_accounting_spot_pkey" PRIMARY KEY ("spot_id")
);

CREATE TABLE "niho_app_accounting_wallet" (
    "wallet_id" TEXT NOT NULL,
    "spot_id" TEXT NOT NULL,
    "payment_method" TEXT NOT NULL,
    CONSTRAINT "niho_app_accounting_wallet_pkey" PRIMARY KEY ("wallet_id"),
    CONSTRAINT "niho_app_accounting_wallet_payment_method_check"
        CHECK ("payment_method" IN ('CASH', 'PAYPAY', 'BANK_TRANSFER', 'CARD', 'OTHER', 'STRIPE'))
);

CREATE UNIQUE INDEX "niho_app_accounting_wallet_spot_id_payment_method_key"
    ON "niho_app_accounting_wallet"("spot_id", "payment_method");

CREATE TABLE "niho_app_accounting_record" (
    "spot_id" TEXT NOT NULL,
    "source_kind" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "wallet_transaction_id" TEXT,
    "current" JSONB NOT NULL,
    "needs_correction" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "niho_app_accounting_record_pkey" PRIMARY KEY ("spot_id", "source_kind", "source_id"),
    CONSTRAINT "niho_app_accounting_record_revision_check" CHECK ("revision" > 0),
    CONSTRAINT "niho_app_accounting_record_source_kind_check"
        CHECK ("source_kind" IN ('MANUAL', 'BILLING_SALE', 'BILLING_REFUND'))
);

CREATE INDEX "niho_app_accounting_record_wallet_transaction_id_idx"
    ON "niho_app_accounting_record"("wallet_transaction_id");

ALTER TABLE "niho_app_accounting_wallet" ADD CONSTRAINT "niho_app_accounting_wallet_wallet_id_fkey"
    FOREIGN KEY ("wallet_id") REFERENCES "wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "niho_app_accounting_wallet" ADD CONSTRAINT "niho_app_accounting_wallet_spot_id_fkey"
    FOREIGN KEY ("spot_id") REFERENCES "niho_app_accounting_spot"("spot_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "niho_app_accounting_record" ADD CONSTRAINT "niho_app_accounting_record_spot_id_fkey"
    FOREIGN KEY ("spot_id") REFERENCES "niho_app_accounting_spot"("spot_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "niho_app_accounting_record" ADD CONSTRAINT "niho_app_accounting_record_wallet_transaction_id_fkey"
    FOREIGN KEY ("wallet_transaction_id") REFERENCES "wallet_transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
