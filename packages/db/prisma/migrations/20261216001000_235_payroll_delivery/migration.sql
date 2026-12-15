ALTER TABLE "payroll_settings" ADD COLUMN "retired_paper_only" BOOLEAN NOT NULL DEFAULT false;

CREATE TYPE "payroll_delivery_kind" AS ENUM ('monthly', 'bonus', 'withholding');

CREATE TABLE "payroll_delivery" (
    "id" TEXT NOT NULL,
    "kind" "payroll_delivery_kind" NOT NULL,
    "source_id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "electronic" BOOLEAN NOT NULL,
    "available_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "seen_at" TIMESTAMPTZ(6),
    "handed_at" TIMESTAMPTZ(6),
    "queued_at" TIMESTAMPTZ(6),
    CONSTRAINT "payroll_delivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "payroll_delivery_kind_source_id_employee_id_key" ON "payroll_delivery"("kind", "source_id", "employee_id");
CREATE INDEX "payroll_delivery_employee_id_available_at_idx" ON "payroll_delivery"("employee_id", "available_at");
CREATE INDEX "payroll_delivery_available_at_revoked_at_queued_at_idx" ON "payroll_delivery"("available_at", "revoked_at", "queued_at");

ALTER TABLE "payroll_delivery" ADD CONSTRAINT "payroll_delivery_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
