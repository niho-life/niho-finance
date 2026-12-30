ALTER TABLE "company" ADD COLUMN "local_tax" JSONB, ADD COLUMN "pre_book_tax" JSONB;

UPDATE "company" SET "local_tax" = '{
  "prefecture": {"name":"神奈川県","perCapitaAnnual":"20000","corporateTaxRateBp":100},
  "municipality": {"name":"鎌倉市","perCapitaAnnual":"50000","corporateTaxRateBp":600}
}'::jsonb;
