ALTER TABLE "document"
  ADD COLUMN "split_parent_id" TEXT,
  ADD COLUMN "split_suggestion" JSONB,
  ADD COLUMN "split_dismissed_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "document_split_parent_id_fkey" FOREIGN KEY ("split_parent_id")
    REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "document_split_parent_id_idx" ON "document"("split_parent_id");
