CREATE TYPE "year_end_submission_status" AS ENUM ('requested','draft','submitted','returned','accepted');

CREATE TABLE "year_end_submission" (
    "id" TEXT PRIMARY KEY,
    "year" INTEGER NOT NULL,
    "employee_id" TEXT NOT NULL REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "due_date" DATE NOT NULL,
    "status" "year_end_submission_status" NOT NULL DEFAULT 'requested',
    "step" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "encrypted" TEXT,
    "return_step" INTEGER,
    "return_reason" TEXT,
    "reminder_at" TIMESTAMPTZ(6),
    "submitted_at" TIMESTAMPTZ(6)
);
CREATE UNIQUE INDEX "year_end_submission_year_employee_id_key" ON "year_end_submission" ("year","employee_id");
CREATE INDEX "year_end_submission_status_due_date_idx" ON "year_end_submission" ("status","due_date");
CREATE INDEX "year_end_submission_employee_id_idx" ON "year_end_submission" ("employee_id");

CREATE TABLE "year_end_submission_file" (
    "id" TEXT PRIMARY KEY,
    "submission_id" TEXT NOT NULL REFERENCES "year_end_submission"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "category" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "encrypted" TEXT NOT NULL
);
CREATE INDEX "year_end_submission_file_submission_id_idx" ON "year_end_submission_file" ("submission_id");

CREATE TABLE "year_end_settlement_setting" (
    "year" INTEGER PRIMARY KEY,
    "target" TEXT NOT NULL,
    "january_approved" BOOLEAN NOT NULL DEFAULT false
);
ALTER TABLE "payroll_year_end" ADD COLUMN "settled_bonus_run_id" TEXT REFERENCES "payroll_bonus_run"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "payroll_year_end_settled_bonus_run_id_idx" ON "payroll_year_end" ("settled_bonus_run_id");
