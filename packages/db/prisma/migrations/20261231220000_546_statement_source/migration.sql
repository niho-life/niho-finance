ALTER TABLE "import_batch" ADD COLUMN "source_key" TEXT;
CREATE INDEX "import_batch_wallet_id_source_key_idx" ON "import_batch"("wallet_id", "source_key");
