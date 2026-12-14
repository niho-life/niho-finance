CREATE TABLE "document_email" (
  "document_id" TEXT PRIMARY KEY REFERENCES "document"("id") ON DELETE RESTRICT,
  "message_key" TEXT NOT NULL UNIQUE,
  "preview_text" TEXT NOT NULL,
  "needs_original" BOOLEAN NOT NULL,
  "skipped_attachments" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "document_email_attachment" (
  "email_id" TEXT NOT NULL REFERENCES "document_email"("document_id") ON DELETE RESTRICT,
  "document_id" TEXT NOT NULL REFERENCES "document"("id") ON DELETE RESTRICT,
  PRIMARY KEY ("email_id", "document_id")
);
CREATE INDEX "document_email_attachment_document_id_idx" ON "document_email_attachment"("document_id");
