CREATE TABLE "segment_allocation" (
    "id" TEXT PRIMARY KEY,
    "fiscal_year_id" TEXT NOT NULL UNIQUE REFERENCES "fiscal_year"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "weights" JSONB NOT NULL
);
