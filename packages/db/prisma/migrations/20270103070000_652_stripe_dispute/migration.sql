CREATE TABLE stripe_dispute (
  stripe_account_link_id text NOT NULL REFERENCES stripe_account_link(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  dispute_id text NOT NULL,
  charge_id text,
  invoice_id text REFERENCES invoice(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  amount bigint NOT NULL CHECK (amount > 0),
  status text NOT NULL,
  due_at timestamptz(6),
  checked_at timestamptz(6) NOT NULL,
  PRIMARY KEY (stripe_account_link_id, dispute_id)
);
CREATE INDEX stripe_dispute_invoice_id_idx ON stripe_dispute(invoice_id);

CREATE FUNCTION ledger_stripe_dispute_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: stripe dispute cannot be deleted';
  END IF;
  IF NEW.stripe_account_link_id <> OLD.stripe_account_link_id OR NEW.dispute_id <> OLD.dispute_id
    OR NEW.amount <> OLD.amount
    OR (OLD.charge_id IS NOT NULL AND NEW.charge_id IS DISTINCT FROM OLD.charge_id)
    OR (OLD.invoice_id IS NOT NULL AND NEW.invoice_id IS DISTINCT FROM OLD.invoice_id) THEN
    RAISE EXCEPTION 'ledger guard: stripe dispute identity is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER stripe_dispute_guard BEFORE UPDATE OR DELETE ON stripe_dispute
  FOR EACH ROW EXECUTE FUNCTION ledger_stripe_dispute_guard();
