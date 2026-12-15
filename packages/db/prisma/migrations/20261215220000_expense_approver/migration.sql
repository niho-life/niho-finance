ALTER TABLE "app_user" ADD COLUMN "default_expense_approver" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "app_user_default_expense_approver_key" ON "app_user"("default_expense_approver") WHERE "default_expense_approver";
