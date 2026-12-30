CREATE TYPE "pay_type" AS ENUM ('monthly', 'daily', 'hourly');

ALTER TABLE "employee"
  ADD COLUMN "pay_type" "pay_type" NOT NULL DEFAULT 'monthly',
  ADD COLUMN "unit_pay" BIGINT,
  ADD COLUMN "daily_work_minutes" INTEGER,
  ADD COLUMN "commute_daily" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "employee_wage_type_check" CHECK (
    ("pay_type" = 'monthly' AND "unit_pay" IS NULL AND "daily_work_minutes" IS NULL AND NOT "commute_daily")
    OR ("kind" = 'employee' AND "pay_type" IN ('daily', 'hourly')
        AND "unit_pay" IS NOT NULL AND "unit_pay" > 0
        AND "daily_work_minutes" IS NOT NULL AND "daily_work_minutes" BETWEEN 1 AND 1440)
  );
