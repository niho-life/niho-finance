-- CreateEnum
CREATE TYPE "customer_kind" AS ENUM ('company', 'person');

-- CreateEnum
CREATE TYPE "customer_record_kind" AS ENUM ('phone', 'message', 'visit', 'meeting', 'memo');

-- CreateEnum
CREATE TYPE "deal_stage_kind" AS ENUM ('open', 'hold', 'won', 'lost');

-- CreateEnum
CREATE TYPE "deal_loss_reason" AS ENUM ('price', 'competitor', 'timing', 'unreachable', 'other');

-- AlterTable
ALTER TABLE "company" ADD COLUMN     "customers_enabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "app_user" ADD COLUMN     "customer_access" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "customer" (
    "id" TEXT NOT NULL,
    "kind" "customer_kind" NOT NULL,
    "name" TEXT NOT NULL,
    "name_kana" TEXT,
    "phone" TEXT,
    "mobile" TEXT,
    "email" TEXT,
    "address" TEXT,
    "source" TEXT,
    "memo" TEXT,
    "search_text" TEXT NOT NULL,
    "assignee_id" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT,

    CONSTRAINT "customer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_contact" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_kana" TEXT,
    "phone" TEXT,
    "mobile" TEXT,
    "email" TEXT,
    "role" TEXT,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT,

    CONSTRAINT "customer_contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_record" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "deal_id" TEXT,
    "contact_id" TEXT,
    "kind" "customer_record_kind" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "content" TEXT NOT NULL,
    "search_text" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT,

    CONSTRAINT "customer_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_record_version" (
    "id" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "kind" "customer_record_kind" NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "content" TEXT NOT NULL,
    "edited_at" TIMESTAMPTZ(6) NOT NULL,
    "edited_by_id" TEXT NOT NULL,

    CONSTRAINT "customer_record_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_task" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "deal_id" TEXT,
    "content" TEXT NOT NULL,
    "due_on" DATE NOT NULL,
    "assignee_id" TEXT NOT NULL,
    "done_at" TIMESTAMPTZ(6),
    "done_by_id" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT,

    CONSTRAINT "customer_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deal" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "stage_id" TEXT NOT NULL,
    "amount" BIGINT,
    "expected_on" DATE,
    "assignee_id" TEXT,
    "closed_on" DATE,
    "loss_reason" "deal_loss_reason",
    "loss_note" TEXT,
    "memo" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "deleted_at" TIMESTAMPTZ(6),
    "deleted_by_id" TEXT,

    CONSTRAINT "deal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deal_stage" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "deal_stage_kind" NOT NULL,
    "position" INTEGER NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "deal_stage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deal_stage_change" (
    "id" TEXT NOT NULL,
    "deal_id" TEXT NOT NULL,
    "from_stage_id" TEXT,
    "to_stage_id" TEXT NOT NULL,
    "changed_at" TIMESTAMPTZ(6) NOT NULL,
    "changed_by_id" TEXT NOT NULL,

    CONSTRAINT "deal_stage_change_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_assignee_id_idx" ON "customer"("assignee_id");

-- CreateIndex
CREATE INDEX "customer_contact_customer_id_idx" ON "customer_contact"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_contact_id_customer_id_key" ON "customer_contact"("id", "customer_id");

-- CreateIndex
CREATE INDEX "customer_record_customer_id_occurred_at_id_idx" ON "customer_record"("customer_id", "occurred_at", "id");

-- CreateIndex
CREATE INDEX "customer_record_version_record_id_edited_at_idx" ON "customer_record_version"("record_id", "edited_at");

-- CreateIndex
CREATE INDEX "customer_task_assignee_id_done_at_due_on_idx" ON "customer_task"("assignee_id", "done_at", "due_on");

-- CreateIndex
CREATE INDEX "customer_task_customer_id_done_at_due_on_idx" ON "customer_task"("customer_id", "done_at", "due_on");

-- CreateIndex
CREATE INDEX "deal_customer_id_idx" ON "deal"("customer_id");

-- CreateIndex
CREATE INDEX "deal_stage_id_expected_on_idx" ON "deal"("stage_id", "expected_on");

-- CreateIndex
CREATE UNIQUE INDEX "deal_id_customer_id_key" ON "deal"("id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "deal_stage_name_key" ON "deal_stage"("name");

-- CreateIndex
CREATE INDEX "deal_stage_change_deal_id_changed_at_id_idx" ON "deal_stage_change"("deal_id", "changed_at", "id");

-- AddForeignKey
ALTER TABLE "customer" ADD CONSTRAINT "customer_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer" ADD CONSTRAINT "customer_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer" ADD CONSTRAINT "customer_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_contact" ADD CONSTRAINT "customer_contact_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_contact" ADD CONSTRAINT "customer_contact_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_deal_id_customer_id_fkey" FOREIGN KEY ("deal_id", "customer_id") REFERENCES "deal"("id", "customer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_contact_id_customer_id_fkey" FOREIGN KEY ("contact_id", "customer_id") REFERENCES "customer_contact"("id", "customer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record_version" ADD CONSTRAINT "customer_record_version_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "customer_record"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_record_version" ADD CONSTRAINT "customer_record_version_edited_by_id_fkey" FOREIGN KEY ("edited_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_deal_id_customer_id_fkey" FOREIGN KEY ("deal_id", "customer_id") REFERENCES "deal"("id", "customer_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_done_by_id_fkey" FOREIGN KEY ("done_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal" ADD CONSTRAINT "deal_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal" ADD CONSTRAINT "deal_stage_id_fkey" FOREIGN KEY ("stage_id") REFERENCES "deal_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal" ADD CONSTRAINT "deal_assignee_id_fkey" FOREIGN KEY ("assignee_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal" ADD CONSTRAINT "deal_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal" ADD CONSTRAINT "deal_deleted_by_id_fkey" FOREIGN KEY ("deleted_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_deal_id_fkey" FOREIGN KEY ("deal_id") REFERENCES "deal"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_from_stage_id_fkey" FOREIGN KEY ("from_stage_id") REFERENCES "deal_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_to_stage_id_fkey" FOREIGN KEY ("to_stage_id") REFERENCES "deal_stage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_stage_change" ADD CONSTRAINT "deal_stage_change_changed_by_id_fkey" FOREIGN KEY ("changed_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "customer" ADD CONSTRAINT "customer_name_required" CHECK ("name" ~ '[^[:space:]　]');
ALTER TABLE "customer" ADD CONSTRAINT "customer_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));

ALTER TABLE "customer_contact" ADD CONSTRAINT "customer_contact_name_required" CHECK ("name" ~ '[^[:space:]　]');
ALTER TABLE "customer_contact" ADD CONSTRAINT "customer_contact_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));

ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_content_required" CHECK ("content" ~ '[^[:space:]　]');
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));

ALTER TABLE "customer_record_version" ADD CONSTRAINT "customer_record_version_content_required" CHECK ("content" ~ '[^[:space:]　]');

ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_content_required" CHECK ("content" ~ '[^[:space:]　]');
ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));

ALTER TABLE "deal" ADD CONSTRAINT "deal_title_required" CHECK ("title" ~ '[^[:space:]　]');
ALTER TABLE "deal" ADD CONSTRAINT "deal_deleted_pair" CHECK (("deleted_at" IS NULL) = ("deleted_by_id" IS NULL));

ALTER TABLE "deal_stage" ADD CONSTRAINT "deal_stage_name_required" CHECK ("name" ~ '[^[:space:]　]');

ALTER TABLE "customer_task" ADD CONSTRAINT "customer_task_done_pair" CHECK (("done_at" IS NULL) = ("done_by_id" IS NULL));
ALTER TABLE "deal" ADD CONSTRAINT "deal_amount_range" CHECK ("amount" BETWEEN 0 AND 999999999999);
CREATE UNIQUE INDEX "deal_stage_single_kind" ON "deal_stage" ("kind") WHERE "kind" <> 'open';

CREATE FUNCTION "deal_stage_change_reject_change"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'deal_stage_change is append-only (% of % rejected)', TG_OP, OLD."id";
END;
$$;

CREATE TRIGGER "deal_stage_change_reject_change"
  BEFORE UPDATE OR DELETE ON "deal_stage_change"
  FOR EACH ROW EXECUTE FUNCTION "deal_stage_change_reject_change"();

CREATE TRIGGER "deal_stage_change_reject_truncate"
  BEFORE TRUNCATE ON "deal_stage_change"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();
