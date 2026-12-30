ALTER TYPE "depreciation_method" ADD VALUE 'manual_annual';

ALTER TABLE "fixed_asset"
  ADD COLUMN "carried_accumulated" BIGINT,
  ADD COLUMN "carried_revised_base" BIGINT,
  ADD COLUMN "months_before" INTEGER,
  ADD COLUMN "annual_amount" BIGINT;

CREATE TABLE "carried_deferred_asset" (
  "account_id" TEXT NOT NULL,
  "paid_on" DATE NOT NULL,
  "cost" BIGINT NOT NULL,
  "amortized" BIGINT NOT NULL,
  CONSTRAINT "carried_deferred_asset_pkey" PRIMARY KEY ("account_id"),
  CONSTRAINT "carried_deferred_asset_amount_check" CHECK ("cost" > 0 AND "amortized" BETWEEN 0 AND "cost"),
  CONSTRAINT "carried_deferred_asset_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
