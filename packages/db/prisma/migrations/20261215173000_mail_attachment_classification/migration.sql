CREATE TYPE "EmailAttachmentDisposition" AS ENUM ('evidence', 'other', 'review');
CREATE TYPE "EmailAttachmentType" AS ENUM ('receipt', 'invoice', 'estimate', 'supporting', 'non_transaction');
CREATE TYPE "EmailAttachmentConfidence" AS ENUM ('high', 'medium', 'low');

ALTER TABLE "document_email"
  ADD COLUMN "sender" TEXT,
  ADD COLUMN "sent_at" TIMESTAMPTZ(6),
  ADD COLUMN "classification" JSONB,
  ADD COLUMN "classified_at" TIMESTAMPTZ(6),
  ADD COLUMN "body_transaction" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "body_transaction_group" TEXT;

ALTER TABLE "document_email_attachment"
  ADD COLUMN "disposition" "EmailAttachmentDisposition" NOT NULL DEFAULT 'evidence',
  ADD COLUMN "type" "EmailAttachmentType",
  ADD COLUMN "confidence" "EmailAttachmentConfidence",
  ADD COLUMN "reason" TEXT,
  ADD COLUMN "transaction_group" TEXT,
  ADD COLUMN "primary" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "paid" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "reviewed_by_user" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "document_email_attachment_email_id_transaction_group_idx"
  ON "document_email_attachment"("email_id", "transaction_group");
