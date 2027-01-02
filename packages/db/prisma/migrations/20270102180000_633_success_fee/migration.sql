CREATE TABLE "deal_fee" (
    "deal_id" TEXT PRIMARY KEY REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "rate_bp" INTEGER NOT NULL,
    "base_name" TEXT NOT NULL,
    "item_name" TEXT NOT NULL DEFAULT '成果報酬',
    "start_on" DATE NOT NULL,
    "end_on" DATE,
    "received_at" TIMESTAMPTZ(6),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "deal_fee_values" CHECK (rate_bp BETWEEN 1 AND 10000 AND end_on >= start_on),
    CONSTRAINT "deal_fee_deleted_pair" CHECK (deleted_at IS NOT NULL OR deleted_by_id IS NULL)
);

CREATE TABLE "deal_fee_result" (
    "id" TEXT PRIMARY KEY,
    "deal_id" TEXT NOT NULL REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "external_id" TEXT,
    "occurred_on" DATE NOT NULL,
    "label" TEXT,
    "base_amount" BIGINT NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "drafted_at" TIMESTAMPTZ(6),
    "invoice_id" TEXT REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "billed_amount" BIGINT,
    "billed_rate_bp" INTEGER,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "deal_fee_result_values" CHECK (base_amount > 0 AND billed_amount >= 0 AND billed_rate_bp BETWEEN 1 AND 10000),
    CONSTRAINT "deal_fee_result_deleted_pair" CHECK (deleted_at IS NOT NULL OR deleted_by_id IS NULL),
    CONSTRAINT "deal_fee_result_manual_delete" CHECK (deleted_at IS NULL OR external_id IS NULL)
);

CREATE INDEX "deal_fee_result_deal_id_idx" ON "deal_fee_result" (deal_id);
CREATE INDEX "deal_fee_result_invoice_id_idx" ON "deal_fee_result" (invoice_id);
CREATE UNIQUE INDEX "deal_fee_result_external_id_unique"
    ON "deal_fee_result" (deal_id, external_id) WHERE external_id IS NOT NULL;
