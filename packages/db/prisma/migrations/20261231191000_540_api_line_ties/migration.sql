-- 19-bank-api §3.3: which line of the bank API each duplicate row of a CSV is (#540).
ALTER TABLE "import_batch" ADD COLUMN "api_line_ties" JSONB;
