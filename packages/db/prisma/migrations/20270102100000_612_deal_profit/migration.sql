ALTER TABLE "company" ADD COLUMN "deal_profit_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "deal_order" (
    "id" TEXT PRIMARY KEY,
    "ordered_on" DATE NOT NULL,
    "title" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "tax_amount" BIGINT NOT NULL DEFAULT 0,
    "order_number" TEXT,
    "quote_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "note" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "deal_id" TEXT NOT NULL REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "deal_order_deal_id_idx" ON "deal_order" ("deal_id");

CREATE TABLE "deal_item" (
    "id" TEXT PRIMARY KEY,
    "kind" TEXT NOT NULL,
    "occurred_on" DATE NOT NULL,
    "description" TEXT NOT NULL,
    "amount" BIGINT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "deal_id" TEXT NOT NULL REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "deal_item_deal_id_idx" ON "deal_item" ("deal_id");

CREATE TABLE "deal_link" (
    "id" TEXT PRIMARY KEY,
    "invoice_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "recurring_invoice_id" TEXT REFERENCES "recurring_invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "journal_entry_id" TEXT REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "amount" BIGINT,
    "basis_amount" BIGINT,
    "purchase_order_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deal_id" TEXT NOT NULL REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "deal_link_deal_id_idx" ON "deal_link" ("deal_id");

CREATE TABLE "deal_plan" (
    "due_on" DATE,
    "planned_cost" BIGINT,
    "completed_on" DATE,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "deal_id" TEXT PRIMARY KEY REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "deal_link_purchase_order_id_idx" ON "deal_link" ("purchase_order_id");

ALTER TABLE "deal_order" ADD CONSTRAINT "deal_order_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));
ALTER TABLE "deal_item" ADD CONSTRAINT "deal_item_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));
ALTER TABLE "deal_link" ADD CONSTRAINT "deal_link_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));
ALTER TABLE "deal_plan" ADD CONSTRAINT "deal_plan_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));
ALTER TABLE "deal_order" ADD CONSTRAINT "deal_order_values" CHECK (amount > 0 AND tax_amount >= 0 AND title ~ '[^[:space:]　]');
ALTER TABLE "deal_item" ADD CONSTRAINT "deal_item_values" CHECK (amount > 0 AND kind IN ('sales','cost') AND description ~ '[^[:space:]　]');
ALTER TABLE "deal_plan" ADD CONSTRAINT "deal_plan_values" CHECK (planned_cost >= 0);
ALTER TABLE "deal_link" ADD CONSTRAINT "deal_link_target" CHECK (num_nonnulls(invoice_id, recurring_invoice_id, journal_entry_id) = 1);
ALTER TABLE "deal_link" ADD CONSTRAINT "deal_link_amount" CHECK ((amount IS NULL) = (basis_amount IS NULL) AND amount > 0 AND basis_amount >= amount);
ALTER TABLE "deal_link" ADD CONSTRAINT "deal_link_purchase" CHECK (purchase_order_id IS NULL OR journal_entry_id IS NOT NULL);
CREATE UNIQUE INDEX "deal_link_invoice_id_active" ON "deal_link" (deal_id, invoice_id) WHERE deleted_at IS NULL AND invoice_id IS NOT NULL;
CREATE UNIQUE INDEX "deal_link_recurring_invoice_id_active" ON "deal_link" (deal_id, recurring_invoice_id) WHERE deleted_at IS NULL AND recurring_invoice_id IS NOT NULL;
CREATE UNIQUE INDEX "deal_link_journal_entry_id_active" ON "deal_link" (deal_id, journal_entry_id) WHERE deleted_at IS NULL AND journal_entry_id IS NOT NULL;

CREATE INDEX "journal_entry_replaced_by_id_idx" ON "journal_entry" ("replaced_by_id");
CREATE INDEX "journal_entry_source_id_idx" ON "journal_entry" ("source_id");
