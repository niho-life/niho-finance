CREATE TYPE "EvidenceDisposition" AS ENUM (
    'outgoing', 'settlement', 'other_recipient', 'non_transaction', 'reminder', 'number_conflict'
);

ALTER TABLE "document"
    ADD COLUMN "evidence_disposition" "EvidenceDisposition",
    ADD COLUMN "expense_decision" BOOLEAN,
    ADD COLUMN "evidence_issuer_key" TEXT,
    ADD COLUMN "evidence_number" TEXT,
    ADD COLUMN "evidence_reference" TEXT,
    ADD COLUMN "related_evidence_id" TEXT,
    ADD CONSTRAINT "document_related_evidence_id_fkey"
        FOREIGN KEY ("related_evidence_id") REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "document_related_evidence_not_self"
        CHECK ("related_evidence_id" IS DISTINCT FROM "id");

CREATE INDEX "document_evidence_issuer_key_evidence_number_idx"
    ON "document" ("evidence_issuer_key", "evidence_number");
CREATE INDEX "document_evidence_issuer_key_evidence_reference_idx"
    ON "document" ("evidence_issuer_key", "evidence_reference");
CREATE INDEX "document_related_evidence_id_idx" ON "document" ("related_evidence_id");

ALTER TABLE "document_email"
    ADD COLUMN "subject" TEXT,
    ADD COLUMN "sender_domain" TEXT,
    ADD COLUMN "link_domains" TEXT[] DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "received_on" DATE,
    ADD COLUMN "original_due_date" DATE,
    ADD COLUMN "read_as_message" BOOLEAN NOT NULL DEFAULT false;
