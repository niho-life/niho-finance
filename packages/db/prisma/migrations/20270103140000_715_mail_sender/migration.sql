ALTER TABLE "document_mail_schedule" ADD COLUMN "held_at" TIMESTAMPTZ(6);

CREATE TABLE "mail_sender" (
  "id" UUID PRIMARY KEY,
  "company_id" TEXT NOT NULL REFERENCES "company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "purpose" TEXT NOT NULL CHECK ("purpose" IN ('customer','internal')),
  "status" TEXT NOT NULL CHECK ("status" IN ('candidate','active')),
  "kind" TEXT NOT NULL CHECK ("kind" IN ('google','smtp')),
  "host" TEXT NOT NULL,
  "port" INTEGER NOT NULL CHECK ("port" IN (465,587)),
  "username" TEXT NOT NULL,
  "password_cipher" TEXT NOT NULL,
  "from_name" TEXT NOT NULL,
  "from_address" TEXT NOT NULL,
  "test_to" TEXT,
  "tested_at" TIMESTAMPTZ(6),
  "test_result" TEXT,
  "auth_failures" INTEGER NOT NULL DEFAULT 0,
  "stopped_at" TIMESTAMPTZ(6),
  "stop_reason" TEXT CHECK ("stop_reason" IN ('auth','restored')),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL
);
CREATE UNIQUE INDEX "mail_sender_company_id_purpose_status_key" ON "mail_sender"("company_id","purpose","status");
