CREATE TABLE "prior_pay" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "employee_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "payment_date" DATE NOT NULL,
  "from_month" TEXT,
  "taxable_pay" BIGINT NOT NULL,
  "non_taxable_pay" BIGINT NOT NULL,
  "social_insurance" BIGINT NOT NULL,
  "employment_insurance" BIGINT NOT NULL,
  "withheld" BIGINT NOT NULL,
  "resident_tax" BIGINT NOT NULL,
  "tax_column" TEXT NOT NULL,
  "dependents" INTEGER,
  "employment_wages" BIGINT,
  "health_smr" BIGINT,
  "pension_smr" BIGINT,
  "fixed_pay" BIGINT,
  "basis_days" INTEGER,
  "work_days" DOUBLE PRECISION,
  "work_minutes" INTEGER,
  "overtime" INTEGER,
  "holiday" INTEGER,
  "night" INTEGER,
  "starts_on" DATE,
  "ends_on" DATE,
  "memo" TEXT NOT NULL DEFAULT '',
  "version" INTEGER NOT NULL DEFAULT 1,
  "history" JSONB NOT NULL DEFAULT '[]',
  "deleted_at" TIMESTAMPTZ(6),
  FOREIGN KEY ("employee_id") REFERENCES "employee" ("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CHECK (kind IN ('monthly', 'bonus') AND tax_column IN ('kou', 'otsu')),
  CHECK (version > 0 AND jsonb_typeof(history) = 'array'),
  CHECK (from_month IS NULL OR (kind = 'monthly' AND from_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
    AND left(from_month, 4) = to_char(payment_date, 'YYYY') AND from_month <= to_char(payment_date, 'YYYY-MM'))),
  CHECK (taxable_pay >= 0 AND
    non_taxable_pay >= 0 AND
    social_insurance >= 0 AND
    employment_insurance >= 0 AND
    withheld >= 0 AND
    resident_tax >= 0 AND
    employment_wages >= 0 AND
    health_smr >= 0 AND
    pension_smr >= 0 AND
    fixed_pay >= 0),
  CHECK (dependents >= 0 AND basis_days BETWEEN 0 AND 31 AND work_days BETWEEN 0 AND 31),
  CHECK (work_minutes >= 0 AND overtime >= 0 AND holiday >= 0 AND night >= 0),
  CHECK ((starts_on IS NULL AND ends_on IS NULL) OR (starts_on IS NOT NULL AND ends_on IS NOT NULL AND starts_on <= ends_on))
);

CREATE INDEX "prior_pay_employee_id_payment_date_idx" ON "prior_pay" ("employee_id", "payment_date");
CREATE UNIQUE INDEX "prior_pay_active_key" ON "prior_pay" ("employee_id", "kind", "payment_date")
  WHERE "deleted_at" IS NULL;

CREATE FUNCTION "ledger_prior_pay_reject_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger guard: prior_pay % cannot be deleted (set deleted_at instead)', OLD."id";
END;
$$;
CREATE TRIGGER "prior_pay_reject_delete" BEFORE DELETE ON "prior_pay"
  FOR EACH ROW EXECUTE FUNCTION "ledger_prior_pay_reject_delete"();
CREATE TRIGGER "prior_pay_reject_truncate" BEFORE TRUNCATE ON "prior_pay"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();
