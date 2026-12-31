ALTER TABLE "wallet"
  ADD COLUMN "statement_url" TEXT,
  ADD COLUMN "statement_reminder" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "statement_none_through" DATE,
  -- The address is opened from the screen: also holds for a restored backup.
  ADD CONSTRAINT "wallet_statement_url_https" CHECK ("statement_url" LIKE 'https://%');
