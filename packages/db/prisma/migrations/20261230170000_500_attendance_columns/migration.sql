ALTER TABLE "attendance_summary"
  ALTER COLUMN "scheduled_days" TYPE NUMERIC(4,1),
  ALTER COLUMN "attended_days" TYPE NUMERIC(4,1),
  ALTER COLUMN "absent_days" TYPE NUMERIC(4,1),
  ADD COLUMN "paid_leave_days" NUMERIC(4,1) NOT NULL DEFAULT 0,
  ADD COLUMN "paid_leave_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "within_minutes" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "worked_minutes" INTEGER;

ALTER TABLE "payroll_settings"
  ADD COLUMN "average_work_minutes" INTEGER,
  ADD COLUMN "attendance_mapping" JSONB;
