BEGIN;
ALTER TABLE "app_user" ADD COLUMN "payroll_access" BOOLEAN NOT NULL DEFAULT false;
UPDATE "app_user" SET "payroll_access" = true WHERE "role" = 'accountant';
COMMIT;
