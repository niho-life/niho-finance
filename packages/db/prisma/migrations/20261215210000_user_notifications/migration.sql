CREATE TYPE "notification_kind" AS ENUM ('approval_requested', 'expense_returned', 'expense_rejected', 'expense_paid', 'payroll_published', 'year_end_requested');
CREATE TYPE "notification_status" AS ENUM ('pending', 'sending', 'sent', 'skipped', 'failed', 'uncertain');

CREATE TABLE "notification" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "recipient_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "kind" "notification_kind" NOT NULL,
    "event_key" TEXT NOT NULL,
    "resource_id" TEXT,
    "status" "notification_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMPTZ(6),
    "delivery_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_attempts_nonnegative" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX "notification_recipient_id_kind_event_key_key" ON "notification"("recipient_id", "kind", "event_key");
CREATE INDEX "notification_status_next_attempt_at_idx" ON "notification"("status", "next_attempt_at");
CREATE INDEX "notification_delivery_id_idx" ON "notification"("delivery_id");
