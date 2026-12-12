-- AlterEnum
ALTER TYPE "document_source" ADD VALUE 'niho_app';

-- CreateTable
CREATE TABLE "niho_app_wallet_link" (
    "wallet_id" TEXT NOT NULL,
    "spot_id" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "cursor" JSONB,
    "last_synced_at" TIMESTAMPTZ(6),
    "id" TEXT NOT NULL,

    CONSTRAINT "niho_app_wallet_link_method_check" CHECK ("method" IN ('cash', 'paypay')),
    CONSTRAINT "niho_app_wallet_link_pkey" PRIMARY KEY ("wallet_id")
);

-- CreateTable
CREATE TABLE "niho_app_record" (
    "spot_id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "revision" JSONB NOT NULL,
    "stripe_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "wallet_transaction_id" TEXT,

    CONSTRAINT "niho_app_record_version_check" CHECK ("version" > 0),
    CONSTRAINT "niho_app_record_pkey" PRIMARY KEY ("spot_id","record_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "niho_app_wallet_link_id_key" ON "niho_app_wallet_link"("id");

-- CreateIndex
CREATE UNIQUE INDEX "niho_app_wallet_link_spot_id_method_key" ON "niho_app_wallet_link"("spot_id", "method");

-- CreateIndex
CREATE UNIQUE INDEX "niho_app_record_wallet_transaction_id_key" ON "niho_app_record"("wallet_transaction_id");

-- CreateIndex
CREATE INDEX "niho_app_record_stripe_ids_idx" ON "niho_app_record" USING GIN ("stripe_ids");

-- AddForeignKey
ALTER TABLE "niho_app_wallet_link" ADD CONSTRAINT "niho_app_wallet_link_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "niho_app_record" ADD CONSTRAINT "niho_app_record_wallet_transaction_id_fkey" FOREIGN KEY ("wallet_transaction_id") REFERENCES "wallet_transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;
