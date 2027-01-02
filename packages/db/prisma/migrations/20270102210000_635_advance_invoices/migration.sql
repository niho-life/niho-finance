ALTER TABLE "invoice"
  ADD COLUMN "advance" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "advances" JSONB,
  ADD CONSTRAINT "invoice_advance_fields" CHECK (
    NOT "advance" OR (
      "doc_type" = 'invoice' AND "journal_entry_id" IS NULL
      AND "revenue_date" IS NULL AND "advances" IS NULL
      AND "source_invoice_id" IS NULL AND "recurring_invoice_id" IS NULL
      AND "deal_order_id" IS NULL
    )
  );
