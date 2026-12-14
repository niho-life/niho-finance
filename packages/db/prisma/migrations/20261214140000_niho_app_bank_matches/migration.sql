ALTER TABLE "niho_app_record"
  ADD COLUMN "match_amount" BIGINT,
  ADD COLUMN "match_date" DATE,
  ADD COLUMN "match_document_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "matched_transaction_id" TEXT,
  ADD COLUMN "matched_version" INTEGER,
  ADD COLUMN "matched_document_link_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE INDEX "niho_app_record_match_amount_match_date_idx"
  ON "niho_app_record"("match_amount", "match_date");
CREATE UNIQUE INDEX "niho_app_record_matched_transaction_id_key"
  ON "niho_app_record"("matched_transaction_id");
ALTER TABLE "niho_app_record" ADD CONSTRAINT "niho_app_record_matched_transaction_id_fkey"
  FOREIGN KEY ("matched_transaction_id") REFERENCES "wallet_transaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Replay existing candidate revisions once to retrieve and verify their original evidence.
UPDATE "niho_app_wallet_link" AS link SET "cursor" = NULL
WHERE EXISTS (
  SELECT 1 FROM "niho_app_record" AS record
  WHERE record."spot_id" = link."spot_id" AND record."revision"->>'kind' = 'movement'
    AND (record."revision"->>'method' = 'bank_transfer'
      OR (record."revision"->>'method' = 'other' AND record."revision"->>'type' IN ('income', 'expense')))
);
