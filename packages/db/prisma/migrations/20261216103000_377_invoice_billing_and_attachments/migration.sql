ALTER TABLE "invoice_source" ADD COLUMN "basis_amount" BIGINT;
ALTER TABLE "document" ADD COLUMN "mail_attachment_only" BOOLEAN NOT NULL DEFAULT FALSE;
