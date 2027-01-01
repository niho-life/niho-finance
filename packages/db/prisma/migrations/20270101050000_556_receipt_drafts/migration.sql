CREATE TABLE "api_receipt_draft" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "body" JSONB NOT NULL,
  "issued_at" TIMESTAMPTZ(6)
);
