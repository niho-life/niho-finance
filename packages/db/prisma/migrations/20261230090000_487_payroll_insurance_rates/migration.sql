CREATE TYPE "employment_insurance_business" AS ENUM ('general', 'agriculture_sake', 'construction');

ALTER TABLE "payroll_settings"
  ADD COLUMN "kenpo_prefecture" TEXT,
  ADD COLUMN "employment_insurance_business" "employment_insurance_business",
  ADD CONSTRAINT "payroll_settings_kenpo_prefecture_check"
    CHECK ("kenpo_prefecture" ~ '^(0[1-9]|[1-3][0-9]|4[0-7])$');

INSERT INTO "payroll_settings" ("id", "kenpo_prefecture", "employment_insurance_business")
SELECT 1, '14', 'general'::"employment_insurance_business"
WHERE EXISTS (SELECT 1 FROM "company")
ON CONFLICT ("id") DO UPDATE SET
  "kenpo_prefecture" = EXCLUDED."kenpo_prefecture",
  "employment_insurance_business" = EXCLUDED."employment_insurance_business";
