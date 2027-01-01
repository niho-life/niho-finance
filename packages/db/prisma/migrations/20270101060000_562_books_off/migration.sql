ALTER TABLE "company" ADD COLUMN "books_enabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "account" ADD COLUMN "export_name" TEXT;

CREATE TABLE "journal_export" (
    "id" TEXT PRIMARY KEY,
    "company_id" TEXT NOT NULL REFERENCES "company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "no" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT NOT NULL,
    "format" TEXT NOT NULL CHECK ("format" IN ('freee', 'yayoi')),
    "count" INTEGER NOT NULL CHECK ("count" > 0),
    "file_name" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6)
);
CREATE UNIQUE INDEX "journal_export_company_id_no_key" ON "journal_export"("company_id", "no");

CREATE TABLE "journal_export_entry" (
    "export_id" TEXT NOT NULL REFERENCES "journal_export"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "entry_id" TEXT NOT NULL REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
    "cancelled_at" TIMESTAMPTZ(6),
    PRIMARY KEY ("export_id", "entry_id")
);
CREATE INDEX "journal_export_entry_entry_id_idx" ON "journal_export_entry"("entry_id");
CREATE UNIQUE INDEX "journal_export_entry_active_key" ON "journal_export_entry"("entry_id")
    WHERE "cancelled_at" IS NULL;
