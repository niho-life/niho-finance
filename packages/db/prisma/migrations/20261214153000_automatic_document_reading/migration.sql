ALTER TABLE "document"
    ADD COLUMN "auto_read_queued_at" TIMESTAMPTZ(6),
    ADD COLUMN "auto_read_error" TEXT,
    ADD COLUMN "read_lease_id" TEXT,
    ADD COLUMN "read_lease_until" TIMESTAMPTZ(6),
    ADD COLUMN "auto_read_reservation" BIGINT;
