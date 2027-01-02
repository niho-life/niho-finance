CREATE TYPE "invoice_automation" AS ENUM ('none', 'draft', 'issue', 'send');
CREATE TYPE "recurring_invoice_stage" AS ENUM ('pending', 'draft', 'approval', 'issued', 'sending', 'sent', 'skipped');

ALTER TABLE "recurring_invoice"
  ADD COLUMN "automation" "invoice_automation" NOT NULL DEFAULT 'none',
  ADD COLUMN "automation_from" DATE,
  ADD COLUMN "configured_by" TEXT,
  ADD CONSTRAINT "recurring_invoice_automation_check" CHECK (
    "automation" = 'none' OR ("automation_from" IS NOT NULL AND "configured_by" IS NOT NULL)
  );

CREATE TABLE "recurring_invoice_run" (
  "id" TEXT PRIMARY KEY,
  "recurring_invoice_id" TEXT NOT NULL REFERENCES "recurring_invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "date" DATE NOT NULL,
  "automation" "invoice_automation" NOT NULL,
  "configured_by" TEXT NOT NULL,
  "stage" "recurring_invoice_stage" NOT NULL DEFAULT 'pending',
  "reason" TEXT,
  "invoice_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "updated_at" TIMESTAMPTZ(6) NOT NULL
);

CREATE UNIQUE INDEX "recurring_invoice_run_recurring_invoice_id_date_key"
  ON "recurring_invoice_run" ("recurring_invoice_id", "date");
CREATE UNIQUE INDEX "recurring_invoice_run_invoice_id_key" ON "recurring_invoice_run" ("invoice_id");
