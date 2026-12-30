CREATE TYPE "attendance_leave" AS ENUM ('absence', 'paid_leave', 'half_paid_leave', 'special_leave', 'compensatory_leave');
CREATE TYPE "attendance_day_type" AS ENUM ('workday', 'day_off', 'legal_holiday');
CREATE TYPE "attendance_summary_source" AS ENUM ('csv', 'closing');

ALTER TABLE "attendance_day"
  ADD COLUMN "leave" "attendance_leave",
  ADD CONSTRAINT "attendance_day_leave_check" CHECK ("start_at" IS NULL OR "leave" IS NULL OR "leave" = 'half_paid_leave');

ALTER TABLE "employee_work_terms" ADD COLUMN "overtime_exempt" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "attendance_summary"
  ADD COLUMN "source" "attendance_summary_source" NOT NULL DEFAULT 'csv',
  ADD COLUMN "worked_days" INTEGER,
  ADD COLUMN "scheduled_overtime_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "attendance_summary_scheduled_overtime_check"
    CHECK ("scheduled_overtime_minutes" BETWEEN 0 AND "overtime_minutes");

ALTER TABLE "payroll_settings"
  ADD COLUMN "weekly_limit_minutes" INTEGER NOT NULL DEFAULT 2400,
  ADD COLUMN "attendance_pay_month_offset" INTEGER,
  ADD COLUMN "overtime_start_month" INTEGER NOT NULL DEFAULT 4,
  ADD COLUMN "overtime_special_clause" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "overtime_monthly_limit_minutes" INTEGER NOT NULL DEFAULT 2700,
  ADD COLUMN "overtime_yearly_limit_minutes" INTEGER NOT NULL DEFAULT 21600,
  ADD CONSTRAINT "payroll_settings_attendance_limits_check" CHECK (
    "weekly_limit_minutes" IN (2400, 2640)
    AND "attendance_pay_month_offset" BETWEEN 0 AND 2
    AND "overtime_start_month" BETWEEN 1 AND 12
    AND "overtime_monthly_limit_minutes" BETWEEN 1 AND CASE WHEN "overtime_special_clause" THEN 5999 ELSE 2700 END
    AND "overtime_yearly_limit_minutes" BETWEEN 1 AND CASE WHEN "overtime_special_clause" THEN 43200 ELSE 21600 END
  );

CREATE TABLE "attendance_day_override" (
  "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "work_date" DATE NOT NULL,
  "type" "attendance_day_type",
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  "updated_by" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  PRIMARY KEY ("employee_id", "work_date")
);

CREATE TABLE "attendance_closing" (
  "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "month" TEXT NOT NULL,
  "starts_on" DATE NOT NULL,
  "ends_on" DATE NOT NULL,
  "pay_month" TEXT NOT NULL,
  "applied" BOOLEAN NOT NULL,
  "next_day_type" "attendance_day_type",
  "overtime_exempt" BOOLEAN NOT NULL,
  "summary" JSONB NOT NULL,
  "days" JSONB NOT NULL,
  "closed_by" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "closed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reopened_by" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "reopened_at" TIMESTAMPTZ(6),
  "reopen_reason" TEXT,
  PRIMARY KEY ("employee_id", "month"),
  CONSTRAINT "attendance_closing_period_check" CHECK ("starts_on" <= "ends_on")
);

CREATE UNIQUE INDEX "attendance_closing_active_pay_month_key"
  ON "attendance_closing" ("employee_id", "pay_month") WHERE "reopened_at" IS NULL;
