-- CreateTable
CREATE TABLE "customer_import" (
    "id" TEXT NOT NULL,
    "file_name" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT NOT NULL,
    "added" INTEGER NOT NULL,
    "appended" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "undone_at" TIMESTAMPTZ(6),
    "undone_by_id" TEXT,
    "kept" INTEGER,

    CONSTRAINT "customer_import_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_import_fill" (
    "id" TEXT NOT NULL,
    "import_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "contact_id" TEXT,
    "values" JSONB NOT NULL,

    CONSTRAINT "customer_import_fill_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "customer_contact" ADD COLUMN "revision" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "customer" ADD COLUMN "import_id" TEXT;
ALTER TABLE "customer_contact" ADD COLUMN "import_id" TEXT;
ALTER TABLE "customer_record" ADD COLUMN "import_id" TEXT;

-- CreateIndex
CREATE INDEX "customer_import_created_at_idx" ON "customer_import"("created_at");
CREATE INDEX "customer_import_fill_import_id_idx" ON "customer_import_fill"("import_id");
CREATE INDEX "customer_import_id_idx" ON "customer"("import_id");
CREATE INDEX "customer_contact_import_id_idx" ON "customer_contact"("import_id");
CREATE INDEX "customer_record_import_id_idx" ON "customer_record"("import_id");

-- AddForeignKey
ALTER TABLE "customer_import" ADD CONSTRAINT "customer_import_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_import" ADD CONSTRAINT "customer_import_undone_by_id_fkey" FOREIGN KEY ("undone_by_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_import_fill" ADD CONSTRAINT "customer_import_fill_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_import_fill" ADD CONSTRAINT "customer_import_fill_contact_id_customer_id_fkey" FOREIGN KEY ("contact_id", "customer_id") REFERENCES "customer_contact"("id", "customer_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_import_fill" ADD CONSTRAINT "customer_import_fill_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "customer_import"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer" ADD CONSTRAINT "customer_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "customer_import"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_contact" ADD CONSTRAINT "customer_contact_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "customer_import"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_record" ADD CONSTRAINT "customer_record_import_id_fkey" FOREIGN KEY ("import_id") REFERENCES "customer_import"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
