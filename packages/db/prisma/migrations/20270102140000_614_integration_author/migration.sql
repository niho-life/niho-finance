ALTER TABLE "deal_order" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "deal_item" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "deal_link" ALTER COLUMN "created_by_id" DROP NOT NULL;
ALTER TABLE "deal_plan" ALTER COLUMN "created_by_id" DROP NOT NULL;

-- Integration actors have no app_user row. The audit log identifies the actor.
ALTER TABLE "deal_order" DROP CONSTRAINT "deal_order_deleted_pair",
  ADD CONSTRAINT "deal_order_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
ALTER TABLE "deal_item" DROP CONSTRAINT "deal_item_deleted_pair",
  ADD CONSTRAINT "deal_item_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
ALTER TABLE "deal_link" DROP CONSTRAINT "deal_link_deleted_pair",
  ADD CONSTRAINT "deal_link_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
ALTER TABLE "deal_plan" DROP CONSTRAINT "deal_plan_deleted_pair",
  ADD CONSTRAINT "deal_plan_deleted_pair" CHECK ("deleted_at" IS NOT NULL OR "deleted_by_id" IS NULL);
