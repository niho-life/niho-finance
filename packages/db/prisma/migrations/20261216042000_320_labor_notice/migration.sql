ALTER TYPE "notification_kind" ADD VALUE 'labor_notice_issued';
ALTER TABLE "employee" ADD COLUMN "labor_notice_consent_at" TIMESTAMPTZ(6);

CREATE TABLE "labor_notice" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "encrypted" TEXT NOT NULL,
    "consent_at" TIMESTAMPTZ(6),
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "labor_notice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "labor_notice_version_positive" CHECK ("version" > 0),
    CONSTRAINT "labor_notice_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "labor_notice_employee_id_version_key" ON "labor_notice"("employee_id", "version");
