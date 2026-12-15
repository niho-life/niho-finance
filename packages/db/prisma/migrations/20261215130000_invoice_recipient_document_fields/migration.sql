-- Invoice form and document fields (docs/design/18-invoicing.md §18).
-- Existing documents use the previous company honorific by default. The strings are stored in
-- lowercase so the application can render stable Japanese labels without leaking codes.
ALTER TABLE "invoice"
  ADD COLUMN "recipient_honorific" TEXT NOT NULL DEFAULT 'company',
  ADD COLUMN "payment_method" TEXT,
  ADD COLUMN "issuer_contact_name" TEXT,
  ADD COLUMN "internal_memo" TEXT;

ALTER TABLE "invoice"
  ADD CONSTRAINT "invoice_recipient_honorific_check"
    CHECK ("recipient_honorific" IN ('company', 'individual', 'none')),
  ADD CONSTRAINT "invoice_payment_method_check"
    CHECK ("payment_method" IS NULL OR "payment_method" IN ('bank_transfer', 'direct_debit', 'card'));
