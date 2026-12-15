ALTER TABLE "allowance" ADD COLUMN "attendance_treatment" TEXT NOT NULL DEFAULT 'none';
ALTER TABLE "allowance" ADD CONSTRAINT "allowance_attendance_treatment_check" CHECK (
    "attendance_treatment" = 'none' OR ("attendance_treatment" IN ('basis','fixed_overtime') AND "fixed" AND "kind" = 'payment')
);

CREATE TABLE "attendance_summary" (
    "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "pay_month" TEXT NOT NULL,
    "scheduled_days" INTEGER NOT NULL,
    "attended_days" INTEGER NOT NULL,
    "absent_days" INTEGER NOT NULL,
    "lateness_minutes" INTEGER NOT NULL,
    "overtime_minutes" INTEGER NOT NULL,
    "holiday_minutes" INTEGER NOT NULL,
    "night_minutes" INTEGER NOT NULL,
    "over60_minutes" INTEGER NOT NULL,
    "average_work_minutes" INTEGER NOT NULL,
    CONSTRAINT "attendance_summary_pkey" PRIMARY KEY ("pay_month","employee_id")
);
CREATE INDEX "attendance_summary_employee_id_idx" ON "attendance_summary" ("employee_id");

CREATE TABLE "attendance_alias" (
    "name" TEXT PRIMARY KEY,
    "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "attendance_alias_employee_id_idx" ON "attendance_alias" ("employee_id");
