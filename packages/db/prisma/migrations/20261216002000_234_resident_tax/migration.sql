ALTER TABLE "payroll_settings" ADD COLUMN "resident_tax_special_due" BOOLEAN;

CREATE TABLE "resident_tax_year" (
    "year" INTEGER NOT NULL,
    "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "municipality" TEXT NOT NULL,
    "monthly" JSONB NOT NULL,
    CONSTRAINT "resident_tax_year_pkey" PRIMARY KEY ("year", "employee_id")
);
CREATE INDEX "resident_tax_year_employee_id_idx" ON "resident_tax_year" ("employee_id");

CREATE TABLE "resident_tax_municipality" (
    "name" TEXT PRIMARY KEY,
    "designation" TEXT NOT NULL
);
