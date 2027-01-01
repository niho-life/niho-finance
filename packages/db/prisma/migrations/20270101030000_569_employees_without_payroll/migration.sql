ALTER TABLE "employee"
  ADD COLUMN "payroll_ready" BOOLEAN NOT NULL DEFAULT true,
  ALTER COLUMN "birth_date" DROP NOT NULL,
  ADD CONSTRAINT "employee_payroll_birth_date" CHECK (NOT "payroll_ready" OR "birth_date" IS NOT NULL);
