ALTER TABLE "company" ADD COLUMN "attendance_enabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TYPE "notification_kind" ADD VALUE 'attendance_correction_requested';
ALTER TYPE "notification_kind" ADD VALUE 'attendance_correction_approved';
ALTER TYPE "notification_kind" ADD VALUE 'attendance_correction_returned';

CREATE TYPE "attendance_punch_kind" AS ENUM ('clock_in', 'break_start', 'break_end', 'clock_out');
CREATE TYPE "attendance_day_source" AS ENUM ('punch', 'correction', 'entry');
CREATE TYPE "attendance_correction_status" AS ENUM ('pending', 'approved', 'returned', 'withdrawn');

ALTER TABLE "payroll_settings"
  ADD COLUMN "wage_closing_day" INTEGER NOT NULL DEFAULT 31,
  ADD COLUMN "work_start_minutes" INTEGER NOT NULL DEFAULT 540,
  ADD COLUMN "work_end_minutes" INTEGER NOT NULL DEFAULT 1080,
  ADD COLUMN "break_minutes" INTEGER NOT NULL DEFAULT 60,
  ADD COLUMN "legal_holiday" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "week_start" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "public_holidays_off" BOOLEAN NOT NULL DEFAULT true,
  ADD CONSTRAINT "payroll_settings_wage_closing_day_check"
    CHECK ("wage_closing_day" BETWEEN 1 AND 28 OR "wage_closing_day" = 31);

CREATE TABLE "employee_work_terms" (
  "employee_id" TEXT PRIMARY KEY,
  "start_minutes" INTEGER,
  "end_minutes" INTEGER,
  "break_minutes" INTEGER,
  "weekdays" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  "records_attendance" BOOLEAN NOT NULL
);

CREATE TABLE "company_holiday" (
  "date" DATE PRIMARY KEY,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "name" TEXT NOT NULL
);

CREATE TABLE "attendance_punch" (
  "id" TEXT PRIMARY KEY,
  "employee_id" TEXT NOT NULL,
  "kind" "attendance_punch_kind" NOT NULL,
  "punched_at" TIMESTAMPTZ(6) NOT NULL,
  "work_date" DATE NOT NULL,
  "created_by" TEXT NOT NULL,
  "result" JSONB NOT NULL
);
CREATE INDEX "attendance_punch_employee_id_punched_at_idx" ON "attendance_punch" ("employee_id", "punched_at");

CREATE TABLE "attendance_day" (
  "employee_id" TEXT NOT NULL,
  "work_date" DATE NOT NULL,
  "start_at" TIMESTAMPTZ(6),
  "end_at" TIMESTAMPTZ(6),
  "breaks" JSONB NOT NULL,
  "source" "attendance_day_source" NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  "updated_by" TEXT NOT NULL,
  PRIMARY KEY ("employee_id", "work_date")
);
CREATE INDEX "attendance_day_work_date_idx" ON "attendance_day" ("work_date");

CREATE TABLE "attendance_correction" (
  "id" TEXT PRIMARY KEY,
  "employee_id" TEXT NOT NULL,
  "work_date" DATE NOT NULL,
  "requested_by" TEXT NOT NULL,
  "before" JSONB NOT NULL,
  "after" JSONB NOT NULL,
  "day_revision" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "attendance_correction_status" NOT NULL DEFAULT 'pending',
  "approver_id" TEXT,
  "approval_skipped" BOOLEAN NOT NULL DEFAULT false,
  "history" JSONB NOT NULL,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL
);
CREATE INDEX "attendance_correction_employee_id_work_date_idx" ON "attendance_correction" ("employee_id", "work_date");
CREATE INDEX "attendance_correction_approver_id_status_idx" ON "attendance_correction" ("approver_id", "status");
CREATE UNIQUE INDEX "attendance_correction_pending_key"
  ON "attendance_correction" ("employee_id", "work_date") WHERE "status" = 'pending';

ALTER TABLE "employee_work_terms" ADD CONSTRAINT "employee_work_terms_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_punch" ADD CONSTRAINT "attendance_punch_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_punch" ADD CONSTRAINT "attendance_punch_created_by_fkey"
  FOREIGN KEY ("created_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_day" ADD CONSTRAINT "attendance_day_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_day" ADD CONSTRAINT "attendance_day_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_correction" ADD CONSTRAINT "attendance_correction_employee_id_fkey"
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_correction" ADD CONSTRAINT "attendance_correction_requested_by_fkey"
  FOREIGN KEY ("requested_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "attendance_correction" ADD CONSTRAINT "attendance_correction_approver_id_fkey"
  FOREIGN KEY ("approver_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "ledger_attendance_punch_reject_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger guard: attendance_punch is append-only (% of % rejected)', TG_OP, OLD."id";
END;
$$;

CREATE TRIGGER "attendance_punch_reject_change"
  BEFORE UPDATE OR DELETE ON "attendance_punch"
  FOR EACH ROW EXECUTE FUNCTION "ledger_attendance_punch_reject_change"();

CREATE TRIGGER "attendance_punch_reject_truncate"
  BEFORE TRUNCATE ON "attendance_punch"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();
