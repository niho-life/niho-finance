ALTER TABLE "niho_app_wallet_link" DROP CONSTRAINT "niho_app_wallet_link_method_check";
ALTER TABLE "niho_app_wallet_link" ADD CONSTRAINT "niho_app_wallet_link_method_check"
  CHECK ("method" IN ('cash', 'paypay', 'spacemarket', 'instabase'));

CREATE TABLE "niho_app_sales_group" (
  "id" TEXT PRIMARY KEY,
  "spot_id" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "from" DATE NOT NULL,
  "through" DATE NOT NULL,
  "wallet_id" TEXT NOT NULL REFERENCES "wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "draft_id" TEXT REFERENCES "wallet_transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "posted_id" TEXT REFERENCES "wallet_transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "fee_id" TEXT REFERENCES "wallet_transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "payout_complete" BOOLEAN NOT NULL DEFAULT FALSE,
  "ready" BOOLEAN NOT NULL DEFAULT FALSE,
  UNIQUE ("spot_id", "method", "from"),
  UNIQUE ("draft_id"),
  UNIQUE ("posted_id"),
  UNIQUE ("fee_id")
);

CREATE TABLE "niho_app_sales_payout" (
  "transaction_id" TEXT PRIMARY KEY REFERENCES "wallet_transaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "group_id" TEXT NOT NULL REFERENCES "niho_app_sales_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "released_at" TIMESTAMPTZ(6)
);
CREATE INDEX "niho_app_sales_payout_group_id_idx" ON "niho_app_sales_payout"("group_id");

ALTER TABLE "niho_app_record"
  ADD COLUMN "sales_group_id" TEXT REFERENCES "niho_app_sales_group"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD COLUMN "sales_document_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "niho_app_record_sales_group_id_idx" ON "niho_app_record"("sales_group_id");

-- Rebuild only the unposted legacy sales. Posted legacy statements keep their individual history.
UPDATE "niho_app_wallet_link" AS link SET "cursor" = NULL
WHERE EXISTS (
  SELECT 1 FROM "niho_app_record" AS record
  JOIN "wallet_transaction" AS row ON row."id" = record."wallet_transaction_id"
  WHERE record."spot_id" = link."spot_id" AND row."status" = 'pending'
    AND record."revision"->>'kind' = 'movement'
    AND record."revision"->>'type' IN ('sale', 'refund')
    AND record."revision"->>'method' IN ('cash', 'paypay')
);
