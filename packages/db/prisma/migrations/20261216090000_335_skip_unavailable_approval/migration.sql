ALTER TABLE "expense_report" ADD COLUMN "approval_skipped" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "payment_request" ADD COLUMN "approval_skipped" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "expense_report" DROP CONSTRAINT "expense_report_check1";
ALTER TABLE "expense_report" ADD CONSTRAINT "expense_report_approval_route_check"
CHECK (
  ("status" NOT IN ('pending', 'payable', 'paid', 'rejected', 'returned') OR "approver_id" IS NOT NULL OR "approval_skipped")
  AND (NOT "approval_skipped" OR ("approver_id" IS NULL AND "status" IN ('payable', 'paid', 'void')))
);
ALTER TABLE "payment_request" ADD CONSTRAINT "payment_request_approval_route_check"
CHECK (NOT "approval_skipped" OR ("approver_id" IS NULL AND "status" IN ('payable', 'paid', 'void')));
