CREATE TABLE "cash_plan" (
    "id" TEXT PRIMARY KEY,
    "company_id" TEXT NOT NULL UNIQUE REFERENCES "company"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "started_on" DATE NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE "cash_plan_line" (
    "id" TEXT PRIMARY KEY,
    "plan_id" TEXT NOT NULL REFERENCES "cash_plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('sale', 'hire', 'contract', 'once')),
    "name" TEXT NOT NULL,
    "direction" TEXT NOT NULL CHECK ("direction" IN ('in', 'out')),
    "amount" BIGINT NOT NULL CHECK ("amount" >= 0),
    "start_month" TEXT NOT NULL CHECK ("start_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    "end_month" TEXT CHECK ("end_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND "end_month" >= "start_month"),
    "growth_yen" BIGINT NOT NULL DEFAULT 0,
    "growth_bps" INTEGER NOT NULL DEFAULT 0 CHECK ("growth_bps" >= -10000 AND "growth_bps" <= 10000),
    "timing" INTEGER NOT NULL DEFAULT 0 CHECK ("timing" BETWEEN 0 AND 3),
    "account_id" TEXT,
    "segment_id" TEXT,
    "partner_id" TEXT,
    "counterparty" TEXT,
    "insured" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL
);
CREATE INDEX "cash_plan_line_plan_id_deleted_at_idx" ON "cash_plan_line"("plan_id", "deleted_at");

CREATE TABLE "cash_plan_version" (
    "id" TEXT PRIMARY KEY,
    "plan_id" TEXT NOT NULL REFERENCES "cash_plan"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "kind" TEXT NOT NULL CHECK ("kind" IN ('close', 'budget')),
    "key" TEXT NOT NULL,
    "values" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "cash_plan_version_plan_id_kind_key_created_at_idx" ON "cash_plan_version"("plan_id", "kind", "key", "created_at");
