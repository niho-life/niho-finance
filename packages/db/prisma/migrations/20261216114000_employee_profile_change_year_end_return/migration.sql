CREATE TYPE "employee_profile_change_status" AS ENUM ('pending', 'accepted', 'returned', 'withdrawn');

ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'employee_profile_returned';

ALTER TABLE "year_end_submission"
ADD COLUMN "return_requested_at" TIMESTAMPTZ(6);

CREATE TABLE "employee_profile_change_request" (
  "id" TEXT NOT NULL,
  "employee_id" TEXT NOT NULL,
  "encrypted" TEXT NOT NULL,
  "status" "employee_profile_change_status" NOT NULL DEFAULT 'pending',
  "reason_encrypted" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decided_at" TIMESTAMPTZ(6),
  CONSTRAINT "employee_profile_change_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "employee_profile_change_request_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

INSERT INTO "employee_profile_change_request" ("id", "employee_id", "encrypted", "status")
SELECT "change_request_id", "employee_id", "change_encrypted", 'pending'::"employee_profile_change_status"
FROM "employee_profile"
WHERE "change_request_id" IS NOT NULL AND "change_encrypted" IS NOT NULL;

CREATE INDEX "employee_profile_change_request_employee_id_created_at_idx"
ON "employee_profile_change_request"("employee_id", "created_at");
CREATE INDEX "employee_profile_change_request_status_created_at_idx"
ON "employee_profile_change_request"("status", "created_at");

ALTER TABLE "employee_profile"
DROP COLUMN "change_request_id",
DROP COLUMN "change_encrypted";
