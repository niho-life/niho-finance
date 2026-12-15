ALTER TABLE "app_user"
    ADD COLUMN "employee_id" TEXT,
    ADD COLUMN "default_segment_id" TEXT,
    ADD COLUMN "manager_id" TEXT,
    ADD CONSTRAINT "app_user_manager_not_self" CHECK ("manager_id" <> "id"),
    ADD CONSTRAINT "app_user_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "app_user_default_segment_id_fkey" FOREIGN KEY ("default_segment_id") REFERENCES "segment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "app_user_manager_id_fkey" FOREIGN KEY ("manager_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "app_user_employee_id_key" ON "app_user"("employee_id");
CREATE INDEX "app_user_default_segment_id_idx" ON "app_user"("default_segment_id");
CREATE INDEX "app_user_manager_id_idx" ON "app_user"("manager_id");
