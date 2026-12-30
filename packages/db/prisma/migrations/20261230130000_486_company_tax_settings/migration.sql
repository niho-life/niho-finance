ALTER TABLE "company" ADD COLUMN "local_tax" JSONB, ADD COLUMN "pre_book_tax" JSONB;

-- 申告の転記欄は、これまで住所が鎌倉市の会社だけに地方税の額を出していた。ほかの会社は未設定のまま標準の税率で概算する。
UPDATE "company" SET "local_tax" = '{
  "prefecture": {"name":"神奈川県","perCapitaAnnual":"20000","corporateTaxRateBp":100},
  "municipality": {"name":"鎌倉市","perCapitaAnnual":"50000","corporateTaxRateBp":600}
}'::jsonb
WHERE "address" LIKE '%鎌倉市%';
