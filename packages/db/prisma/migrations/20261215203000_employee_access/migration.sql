ALTER TYPE "user_role" ADD VALUE 'employee';
ALTER TABLE "app_user" ADD COLUMN "accepted_at" TIMESTAMPTZ(6);
UPDATE "app_user" SET "accepted_at" = "created_at";
