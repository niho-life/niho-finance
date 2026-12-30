ALTER TABLE manual_open_trade
  ALTER COLUMN journal_entry_id DROP NOT NULL,
  ADD COLUMN account_id text REFERENCES account(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  ADD COLUMN occurred_on date,
  ADD COLUMN title text,
  ADD COLUMN source_number text,
  ADD COLUMN imported_at timestamptz(6),
  ADD COLUMN voided_at timestamptz(6),
  ADD COLUMN void_reason text,
  ADD CONSTRAINT manual_open_trade_origin_check CHECK (
    journal_entry_id IS NOT NULL OR (account_id IS NOT NULL AND occurred_on IS NOT NULL AND title IS NOT NULL)
  ),
  ADD CONSTRAINT manual_open_trade_void_check CHECK (
    voided_at IS NULL OR (journal_entry_id IS NULL AND balance = 0 AND void_reason IS NOT NULL)
  );
