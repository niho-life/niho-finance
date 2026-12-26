-- タイムスタンプ (13-documents §4.3). One row per request; a certificate that arrived is kept with it.
CREATE TYPE "document_timestamp_status" AS ENUM ('sending', 'sent', 'failed', 'unknown', 'verified', 'rejected');

CREATE TABLE "document_timestamp" (
  "id" TEXT NOT NULL,
  "document_id" TEXT NOT NULL,
  "status" "document_timestamp_status" NOT NULL,
  "requested_by" TEXT NOT NULL,
  "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "certificate_key" TEXT,
  "certificate_sha256" TEXT,
  "certificate_byte_size" INTEGER,
  "stamped_at" TIMESTAMPTZ(6),
  "authority" TEXT,
  "expires_at" TIMESTAMPTZ(6),
  "checked_at" TIMESTAMPTZ(6),
  "problem" TEXT,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "document_timestamp_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "document_timestamp_document_id_idx" ON "document_timestamp"("document_id");
CREATE INDEX "document_timestamp_requested_at_idx" ON "document_timestamp"("requested_at");

ALTER TABLE "document_timestamp"
  ADD CONSTRAINT "document_timestamp_document_id_fkey"
  FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- `verified` and `rejected` are what a certificate says: the certificate is kept with them.
ALTER TABLE "document_timestamp" ADD CONSTRAINT "document_timestamp_certificate" CHECK (
  "status" NOT IN ('verified', 'rejected')
  OR num_nonnulls("certificate_key", "certificate_sha256", "certificate_byte_size") = 3
);
ALTER TABLE "document_timestamp" ADD CONSTRAINT "document_timestamp_verified" CHECK (
  "status" <> 'verified' OR num_nonnulls("stamped_at", "authority", "expires_at", "checked_at") = 4
);

CREATE TRIGGER "document_id_in_use" AFTER INSERT OR UPDATE OF "document_id" ON "document_timestamp"
  FOR EACH ROW EXECUTE FUNCTION "ledger_document_in_use"('document_id');
