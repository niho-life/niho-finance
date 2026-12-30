BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM journal_entry WHERE source_kind = 'import' AND kind <> 'reversal') THEN
    RAISE EXCEPTION 'Existing import entries require review before journal import migration';
  END IF;
END $$;

CREATE TYPE journal_import_status AS ENUM ('registered', 'voided');
CREATE TABLE journal_import (
  id text PRIMARY KEY,
  fiscal_year_id text NOT NULL REFERENCES fiscal_year(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  through_date date NOT NULL,
  source_format text NOT NULL,
  accounting_method accounting_method NOT NULL,
  file_name text NOT NULL,
  file_sha256 text NOT NULL,
  status journal_import_status NOT NULL DEFAULT 'registered',
  mapping jsonb NOT NULL,
  reconciliation jsonb NOT NULL,
  difference_reason text,
  entry_count integer NOT NULL CHECK (entry_count BETWEEN 1 AND 5000),
  created_by text NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  voided_by text,
  voided_at timestamptz(6),
  void_reason text,
  CHECK (CASE WHEN status = 'registered' THEN num_nonnulls(voided_by, voided_at, void_reason) = 0
    ELSE num_nonnulls(voided_by, voided_at, void_reason) = 3 END)
);
CREATE UNIQUE INDEX journal_import_registered_year ON journal_import(fiscal_year_id) WHERE status = 'registered';
CREATE UNIQUE INDEX journal_import_registered_file ON journal_import(file_sha256) WHERE status = 'registered';
CREATE TABLE journal_import_item (
  id text PRIMARY KEY,
  import_id text NOT NULL REFERENCES journal_import(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  first_row integer NOT NULL,
  last_row integer NOT NULL,
  source_no text,
  fingerprint text NOT NULL,
  occurrence integer NOT NULL,
  CHECK (first_row > 0 AND last_row >= first_row AND occurrence > 0)
);
CREATE UNIQUE INDEX journal_import_item_import_id_first_row_key ON journal_import_item(import_id, first_row);
CREATE UNIQUE INDEX journal_import_item_import_id_fingerprint_occurrence_key ON journal_import_item(import_id, fingerprint, occurrence);
CREATE UNIQUE INDEX journal_entry_import_source ON journal_entry(source_id)
  WHERE source_kind = 'import' AND kind <> 'reversal';

-- Keep the posted-only row trigger. The last header statement defines the open set.
CREATE FUNCTION ledger_open_journal_batch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('niho_finance.open_journal_batch',
    COALESCE((SELECT jsonb_agg(id) FROM inserted_entries), '[]'::jsonb)::text, true);
  RETURN NULL;
END $$;
CREATE TRIGGER journal_entry_open_batch AFTER INSERT ON journal_entry
  REFERENCING NEW TABLE AS inserted_entries FOR EACH STATEMENT EXECUTE FUNCTION ledger_open_journal_batch();

CREATE OR REPLACE FUNCTION ledger_journal_line_require_open_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT COALESCE(nullif(current_setting('niho_finance.open_journal_batch', true), '')::jsonb
                  ? NEW.journal_entry_id, false) THEN
    RAISE EXCEPTION 'ledger guard: lines can only be added together with their entry (journal_entry %)', NEW.journal_entry_id;
  END IF;
  RETURN NEW;
END $$;
-- Every writer of statement lines, direct ones included. The import takes the lock alone and before
-- the fiscal year, so it is taken here only where no fiscal year is held yet: a line settled with an
-- entry already waits for the fiscal year. A line settled as 無視 is not in the books and may stay.
CREATE FUNCTION guard_carried_statement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.txn_date <> OLD.txn_date OR OLD.status = 'ignored' THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext('journal_import'));
  END IF;
  IF EXISTS (SELECT 1 FROM journal_import i JOIN fiscal_year y ON y.id = i.fiscal_year_id
    WHERE i.status = 'registered' AND NEW.txn_date BETWEEN y.start_date AND i.through_date) THEN
    RAISE EXCEPTION '引き継ぎ済みの期間です';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER wallet_transaction_carried_period BEFORE INSERT OR UPDATE OF txn_date, status ON wallet_transaction
  FOR EACH ROW WHEN (NEW.status <> 'ignored') EXECUTE FUNCTION guard_carried_statement();
COMMIT;
