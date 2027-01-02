ALTER TYPE "notification_kind" ADD VALUE 'customer_tasks_due';
ALTER TABLE "app_user" ADD COLUMN "customer_mail" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "customer" ADD COLUMN "merged_into_id" TEXT, ADD COLUMN "erased_at" TIMESTAMPTZ(6), ADD COLUMN "erased_by_id" TEXT;
CREATE TABLE "customer_merge" (
    "id" TEXT PRIMARY KEY,
    "into_id" TEXT NOT NULL,
    "from_id" TEXT NOT NULL,
    "moved" JSONB NOT NULL,
    "fields" JSONB NOT NULL,
    "contact_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    "undone_at" TIMESTAMPTZ(6),
    "undone_by_id" TEXT
);
CREATE TABLE "customer_distinct" (
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "first_id" TEXT NOT NULL,
    "second_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    PRIMARY KEY ("first_id", "second_id"),
    CONSTRAINT "customer_distinct_order" CHECK ("first_id" < "second_id")
);
CREATE INDEX "customer_merged_into_id_idx" ON "customer"("merged_into_id");
CREATE INDEX "customer_merge_into_id_created_at_idx" ON "customer_merge"("into_id", "created_at");
CREATE INDEX "customer_merge_from_id_idx" ON "customer_merge"("from_id");
ALTER TABLE "customer_merge" ADD CONSTRAINT "customer_merge_into_id_fkey" FOREIGN KEY ("into_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_merge" ADD CONSTRAINT "customer_merge_from_id_fkey" FOREIGN KEY ("from_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_merge" ADD CONSTRAINT "customer_merge_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "customer_contact"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_merge" ADD CONSTRAINT "customer_merge_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_merge" ADD CONSTRAINT "customer_merge_undone_by_id_fkey" FOREIGN KEY ("undone_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_distinct" ADD CONSTRAINT "customer_distinct_first_id_fkey" FOREIGN KEY ("first_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_distinct" ADD CONSTRAINT "customer_distinct_second_id_fkey" FOREIGN KEY ("second_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_distinct" ADD CONSTRAINT "customer_distinct_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer" ADD CONSTRAINT "customer_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer" ADD CONSTRAINT "customer_erased_by_id_fkey" FOREIGN KEY ("erased_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
