ALTER TABLE "customer" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "customer_record" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "customer_record" ADD COLUMN "integration_id" TEXT,
  ADD CONSTRAINT "customer_record_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_record_version" ALTER COLUMN "edited_by_id" DROP NOT NULL;
ALTER TABLE "customer_record_version" ADD COLUMN "integration_id" TEXT,
  ADD CONSTRAINT "customer_record_version_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_task" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "customer_task" ADD COLUMN "integration_id" TEXT,
  ADD CONSTRAINT "customer_task_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "deal" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "deal_stage_change" ALTER COLUMN "changed_by_id" DROP NOT NULL;
ALTER TABLE "deal_stage_change" ADD COLUMN "integration_id" TEXT,
  ADD CONSTRAINT "deal_stage_change_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- An integration deletes without a user: the audit log names it.
ALTER TABLE "customer_contact" DROP CONSTRAINT "customer_contact_deleted_pair",
  ADD CONSTRAINT "customer_contact_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
ALTER TABLE "customer_record" DROP CONSTRAINT "customer_record_deleted_pair",
  ADD CONSTRAINT "customer_record_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
ALTER TABLE "customer_task" DROP CONSTRAINT "customer_task_deleted_pair",
  ADD CONSTRAINT "customer_task_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
ALTER TABLE "customer_task" DROP CONSTRAINT "customer_task_done_pair",
  ADD CONSTRAINT "customer_task_done_pair" CHECK (("done_at" IS NULL) = (COALESCE("done_by_id", "integration_id") IS NULL));
