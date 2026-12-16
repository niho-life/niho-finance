CREATE TABLE "employee_standard_remuneration" (
  "id" TEXT PRIMARY KEY,
  "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "effective_month" TEXT NOT NULL,
  "health" BIGINT,
  "pension" BIGINT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "employee_standard_remuneration_month_check" CHECK ("effective_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT "employee_standard_remuneration_amount_check" CHECK (("health" IS NULL OR "health" > 0) AND ("pension" IS NULL OR "pension" > 0))
);
CREATE UNIQUE INDEX "employee_standard_remuneration_employee_id_effective_month_key"
  ON "employee_standard_remuneration" ("employee_id", "effective_month");
INSERT INTO "employee_standard_remuneration" ("id", "employee_id", "effective_month", "health", "pension")
SELECT 'initial:' || "id", "id", COALESCE(to_char("insured_from", 'YYYY-MM'), '1900-01'), "health_smr", "pension_smr" FROM "employee"
WHERE "health_smr" IS NOT NULL OR "pension_smr" IS NOT NULL;
