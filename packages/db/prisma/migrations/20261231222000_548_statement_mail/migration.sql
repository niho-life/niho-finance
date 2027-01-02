ALTER TABLE "document_email" ADD COLUMN "channel" TEXT;
ALTER TABLE "document" ADD COLUMN "statement_sections" INTEGER;
ALTER TABLE "import_batch" ADD COLUMN "statement_sender" TEXT;
