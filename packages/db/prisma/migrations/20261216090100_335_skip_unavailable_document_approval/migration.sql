ALTER TABLE "document_issue_approval"
  ADD COLUMN "approval_skipped" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "document_approval_skipped_approver"
    CHECK (NOT "approval_skipped" OR ("approver_id" IS NULL AND "status" = 'approved'));
