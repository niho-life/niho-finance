CREATE TYPE "preapproval_status" AS ENUM ('draft', 'pending', 'approved', 'returned', 'rejected');
CREATE TYPE "preapproval_method" AS ENUM ('reimbursement', 'invoice');

ALTER TABLE "company"
  ADD COLUMN "preapproval_threshold" BIGINT CHECK ("preapproval_threshold" > 0);

CREATE TABLE "preapproval_request" (
  "id" TEXT PRIMARY KEY,
  "claimant_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "approver_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "title" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "planned_on" DATE NOT NULL,
  "estimated_amount" BIGINT NOT NULL CHECK ("estimated_amount" > 0),
  "method" "preapproval_method" NOT NULL,
  "memo" TEXT,
  "status" "preapproval_status" NOT NULL DEFAULT 'draft',
  "approval_skipped" BOOLEAN NOT NULL DEFAULT false,
  "revision" INTEGER NOT NULL DEFAULT 0,
  "history" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CHECK ("approver_id" IS NULL OR "approver_id" <> "claimant_id"),
  CHECK ("status" NOT IN ('pending', 'approved') OR "approver_id" IS NOT NULL OR "approval_skipped"),
  CHECK (NOT "approval_skipped" OR ("status" = 'approved' AND "approver_id" IS NULL))
);
CREATE INDEX "preapproval_request_claimant_id_updated_at_idx" ON "preapproval_request" ("claimant_id", "updated_at");
CREATE INDEX "preapproval_request_approver_id_status_idx" ON "preapproval_request" ("approver_id", "status");

CREATE TABLE "preapproval_attachment" (
  "request_id" TEXT PRIMARY KEY REFERENCES "preapproval_request"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "mime" TEXT NOT NULL,
  "encrypted" TEXT NOT NULL
);

ALTER TABLE "expense_report" ADD COLUMN "preapproval_id" TEXT REFERENCES "preapproval_request"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_request" ADD COLUMN "preapproval_id" TEXT REFERENCES "preapproval_request"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "expense_report_preapproval_id_idx" ON "expense_report" ("preapproval_id");
CREATE INDEX "payment_request_preapproval_id_idx" ON "payment_request" ("preapproval_id");

ALTER TYPE "notification_kind" ADD VALUE 'preapproval_requested';
ALTER TYPE "notification_kind" ADD VALUE 'preapproval_approved';
ALTER TYPE "notification_kind" ADD VALUE 'preapproval_returned';
ALTER TYPE "notification_kind" ADD VALUE 'preapproval_rejected';
