ALTER TABLE "company" ADD COLUMN "chat_notifications_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "chat_settings" (
    "company_id" TEXT PRIMARY KEY REFERENCES "company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "destination" TEXT,
    "categories" JSONB NOT NULL DEFAULT '[]',
    "candidate" TEXT,
    "candidate_categories" JSONB NOT NULL DEFAULT '[]',
    "candidate_attempts" INTEGER NOT NULL DEFAULT 0,
    "candidate_next_at" TIMESTAMPTZ(6),
    "test_result" TEXT,
    "stopped_at" TIMESTAMPTZ(6),
    "last_sent_at" TIMESTAMPTZ(6),
    "deadline_day" DATE
);

CREATE TABLE "chat_event" (
    "key" TEXT PRIMARY KEY,
    "company_id" TEXT NOT NULL REFERENCES "chat_settings"("company_id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "chat_event_company_id_status_kind_next_attempt_at_idx"
    ON "chat_event"("company_id", "status", "kind", "next_attempt_at");

CREATE TABLE "chat_attempt" (
    "id" TEXT PRIMARY KEY,
    "scope" TEXT NOT NULL,
    "sent_at" TIMESTAMPTZ(6) NOT NULL
);
CREATE INDEX "chat_attempt_sent_at_idx" ON "chat_attempt"("sent_at");
