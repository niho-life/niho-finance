ALTER TABLE "document" ADD COLUMN "thumbnail" BYTEA;

CREATE TABLE "document_retention" (
  "fiscal_year_id" TEXT NOT NULL,
  "filing_due_date" DATE,
  "tax_loss" BOOLEAN,

  CONSTRAINT "document_retention_pkey" PRIMARY KEY ("fiscal_year_id"),
  CONSTRAINT "document_retention_fiscal_year_id_fkey"
    FOREIGN KEY ("fiscal_year_id") REFERENCES "fiscal_year"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
