CREATE TYPE "invoice_rounding" AS ENUM ('truncate', 'half_up', 'up');

ALTER TABLE "invoice"
  ADD COLUMN "revenue_date" DATE,
  ADD COLUMN "invoice_rounding" "invoice_rounding" NOT NULL DEFAULT 'truncate',
  ADD CONSTRAINT "invoice_revenue_date_type" CHECK ("revenue_date" IS NULL OR "doc_type" = 'invoice');

ALTER TABLE "company"
  ADD COLUMN "billing_closing_day" INTEGER NOT NULL DEFAULT 31,
  ADD COLUMN "billing_due_months" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "billing_due_day" INTEGER NOT NULL DEFAULT 31,
  ADD COLUMN "invoice_rounding" "invoice_rounding" NOT NULL DEFAULT 'truncate',
  ADD CONSTRAINT "company_billing_terms" CHECK (
    "billing_closing_day" BETWEEN 1 AND 31 AND "billing_due_months" BETWEEN 0 AND 3
    AND "billing_due_day" BETWEEN 1 AND 31
    AND ("billing_due_months" > 0 OR "billing_due_day" >= "billing_closing_day")
  );

ALTER TABLE "partner"
  ADD COLUMN "billing_closing_day" INTEGER,
  ADD COLUMN "billing_due_months" INTEGER,
  ADD COLUMN "billing_due_day" INTEGER,
  ADD COLUMN "invoice_rounding" "invoice_rounding",
  ADD CONSTRAINT "partner_billing_terms" CHECK (
    num_nonnulls("billing_closing_day", "billing_due_months", "billing_due_day") IN (0, 3) AND
    "billing_closing_day" BETWEEN 1 AND 31 AND "billing_due_months" BETWEEN 0 AND 3
    AND "billing_due_day" BETWEEN 1 AND 31
    AND ("billing_due_months" > 0 OR "billing_due_day" >= "billing_closing_day")
  );
