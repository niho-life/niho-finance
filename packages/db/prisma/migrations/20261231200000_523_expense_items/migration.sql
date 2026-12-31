ALTER TABLE "expense_item"
  ADD COLUMN "unit_price_tenths" INTEGER,
  ADD COLUMN "book_only_reason" TEXT,
  ADD CONSTRAINT "expense_item_unit_price_positive" CHECK ("unit_price_tenths" > 0);
