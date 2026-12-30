-- 使う機能 (10 §4.9): every existing company keeps what it sees today.
ALTER TABLE "company"
  ADD COLUMN "invoicing_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "payables_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "expense_requests_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "payroll_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "planning_enabled" BOOLEAN NOT NULL DEFAULT true;
