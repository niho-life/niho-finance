CREATE TABLE "transfer_batch" (
  "id" TEXT PRIMARY KEY,
  "request_key" TEXT NOT NULL UNIQUE,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('general', 'payroll', 'bonus')),
  "wallet_id" TEXT NOT NULL REFERENCES "wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "transfer_date" DATE NOT NULL,
  "source_refs" TEXT[] NOT NULL,
  "count" INTEGER NOT NULL CHECK ("count" > 0),
  "total" BIGINT NOT NULL CHECK ("total" > 0),
  "encrypted" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "transfer_batch_source_refs_idx" ON "transfer_batch" USING GIN ("source_refs");
CREATE INDEX "transfer_batch_kind_created_at_idx" ON "transfer_batch" ("kind", "created_at");
