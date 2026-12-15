ALTER TABLE "employee" ADD COLUMN "hired_on" DATE;

CREATE TYPE "allowance_kind" AS ENUM ('payment', 'deduction');
CREATE TYPE "payroll_proration_mode" AS ENUM ('calendar', 'workdays', 'none');

CREATE TABLE "allowance" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "allowance_kind" NOT NULL,
    "fixed" BOOLEAN NOT NULL,
    "taxable" BOOLEAN NOT NULL,
    "social_insurance" BOOLEAN NOT NULL,
    "employment_insurance" BOOLEAN NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "allowance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "employee_allowance" (
    "employee_id" TEXT NOT NULL,
    "allowance_id" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    CONSTRAINT "employee_allowance_pkey" PRIMARY KEY ("employee_id", "allowance_id"),
    CONSTRAINT "employee_allowance_amount_check" CHECK ("amount" >= 0)
);

CREATE TABLE "payroll_settings" (
    "id" INTEGER NOT NULL,
    "proration" "payroll_proration_mode" NOT NULL DEFAULT 'calendar',
    "weekdays" INTEGER[] NOT NULL DEFAULT ARRAY[1, 2, 3, 4, 5]::INTEGER[],
    CONSTRAINT "payroll_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payroll_settings_singleton_check" CHECK ("id" = 1)
);

CREATE UNIQUE INDEX "allowance_name_key" ON "allowance"("name");
CREATE INDEX "employee_allowance_allowance_id_idx" ON "employee_allowance"("allowance_id");

ALTER TABLE "employee_allowance" ADD CONSTRAINT "employee_allowance_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_allowance" ADD CONSTRAINT "employee_allowance_allowance_id_fkey" FOREIGN KEY ("allowance_id") REFERENCES "allowance"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
