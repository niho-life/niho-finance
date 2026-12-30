BEGIN;
ALTER TABLE "import_batch" ADD COLUMN "cancelled_at" TIMESTAMPTZ(6);
ALTER TABLE "wallet_transaction" ADD COLUMN "cancelled_at" TIMESTAMPTZ(6);

DROP INDEX "import_batch_file_sha256_key";
DROP INDEX "wallet_transaction_wallet_id_external_id_key";
CREATE UNIQUE INDEX "import_batch_file_sha256_key" ON "import_batch" ("file_sha256")
  WHERE "cancelled_at" IS NULL;
CREATE UNIQUE INDEX "wallet_transaction_wallet_id_external_id_key"
  ON "wallet_transaction" ("wallet_id", "external_id") WHERE "cancelled_at" IS NULL;
CREATE INDEX "wallet_transaction_import_batch_id_idx" ON "wallet_transaction" ("import_batch_id");
COMMIT;
