ALTER TABLE invoice ADD COLUMN payment_methods text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT invoice_payment_methods_valid CHECK (
    payment_methods <@ ARRAY['bank_transfer','card','direct_debit']::text[]
    AND array_position(payment_methods, NULL) IS NULL
  );

ALTER TABLE recurring_invoice ADD COLUMN payment_methods text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT recurring_invoice_payment_methods_valid CHECK (
    payment_methods <@ ARRAY['bank_transfer','card','direct_debit']::text[]
    AND array_position(payment_methods, NULL) IS NULL
  );

ALTER TABLE company ADD COLUMN invoice_payment_methods text[] NOT NULL DEFAULT '{bank_transfer}',
  ADD CONSTRAINT company_payment_methods_valid CHECK (
    invoice_payment_methods <@ ARRAY['bank_transfer','card','direct_debit']::text[]
    AND array_position(invoice_payment_methods, NULL) IS NULL
  );

-- ledger_invoice_guard rejects all new columns on issued invoices by default.
ALTER TABLE stripe_account_link ADD COLUMN payment_secret_name text,
  ADD CONSTRAINT stripe_payment_key_separate CHECK (payment_secret_name <> secret_name);
CREATE UNIQUE INDEX stripe_one_payment_key ON stripe_account_link ((true))
  WHERE payment_secret_name IS NOT NULL;

CREATE TABLE invoice_card_link (
  invoice_id text PRIMARY KEY REFERENCES invoice(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  stripe_account_link_id text NOT NULL REFERENCES stripe_account_link(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  metadata_id uuid NOT NULL UNIQUE,
  amount bigint NOT NULL CHECK (amount BETWEEN 50 AND 99999999),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  payment_link_id text UNIQUE,
  url text,
  active boolean NOT NULL DEFAULT false,
  synced_at timestamptz(6),
  failure text CHECK (failure IN ('permission','network','rejected')),
  skipped_at timestamptz(6),
  paid_at timestamptz(6),
  claimed_at timestamptz(6),
  CHECK ((payment_link_id IS NULL) = (url IS NULL)),
  CHECK (NOT active OR payment_link_id IS NOT NULL)
);
CREATE INDEX invoice_card_link_stripe_account_link_id_idx ON invoice_card_link(stripe_account_link_id);

CREATE FUNCTION ledger_invoice_card_link_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: invoice card link cannot be deleted';
  END IF;
  IF NEW.invoice_id <> OLD.invoice_id OR NEW.stripe_account_link_id <> OLD.stripe_account_link_id
    OR NEW.metadata_id <> OLD.metadata_id OR NEW.amount <> OLD.amount
    OR (OLD.payment_link_id IS NOT NULL AND NEW.payment_link_id IS DISTINCT FROM OLD.payment_link_id)
    OR (OLD.url IS NOT NULL AND NEW.url IS DISTINCT FROM OLD.url)
    OR (OLD.skipped_at IS NOT NULL AND NEW.skipped_at IS DISTINCT FROM OLD.skipped_at)
    OR (OLD.paid_at IS NOT NULL AND NEW.paid_at IS DISTINCT FROM OLD.paid_at) THEN
    RAISE EXCEPTION 'ledger guard: invoice card link identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_card_link_guard BEFORE UPDATE OR DELETE ON invoice_card_link
  FOR EACH ROW EXECUTE FUNCTION ledger_invoice_card_link_guard();
