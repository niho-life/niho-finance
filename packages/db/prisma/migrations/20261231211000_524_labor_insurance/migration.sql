CREATE TABLE "labor_insurance_year" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "year" INTEGER NOT NULL,
  "version" INTEGER NOT NULL,
  "snapshot" JSONB NOT NULL,
  "estimated" BIGINT NOT NULL,
  "installments" BOOLEAN NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ("year" BETWEEN 2000 AND 9998 AND "version" > 0 AND "estimated" >= 0),
  CHECK (jsonb_typeof("snapshot") = 'object')
);

CREATE UNIQUE INDEX "labor_insurance_year_year_version_key" ON "labor_insurance_year" ("year", "version");

CREATE FUNCTION "ledger_labor_insurance_year_reject_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger guard: labor_insurance_year % cannot be deleted', OLD."id";
END;
$$;
CREATE TRIGGER "labor_insurance_year_reject_delete" BEFORE DELETE ON "labor_insurance_year"
  FOR EACH ROW EXECUTE FUNCTION "ledger_labor_insurance_year_reject_delete"();
CREATE TRIGGER "labor_insurance_year_reject_truncate" BEFORE TRUNCATE ON "labor_insurance_year"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();
CREATE TRIGGER "labor_insurance_year_reject_update" BEFORE UPDATE ON "labor_insurance_year"
  FOR EACH ROW EXECUTE FUNCTION "ledger_labor_insurance_year_reject_delete"();
