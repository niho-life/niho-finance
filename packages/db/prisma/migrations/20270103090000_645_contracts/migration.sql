ALTER TABLE company ADD COLUMN contracts_enabled boolean NOT NULL DEFAULT false;
ALTER TYPE notification_kind ADD VALUE 'contract_deadline';

CREATE TABLE contract (
  id text PRIMARY KEY,
  title text NOT NULL,
  partner_id text REFERENCES partner(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  counterparty text,
  kind text NOT NULL CHECK (kind IN ('outsourcing','sale','lease','nda','maintenance','terms','other')),
  agreed_on date,
  starts_on date,
  ends_on date,
  renewal text NOT NULL CHECK (renewal IN ('auto','none','open')),
  renew_months integer,
  notice_value integer CHECK (notice_value >= 0),
  notice_unit text CHECK (notice_unit IN ('month','day')),
  amount bigint CHECK (amount >= 0),
  amount_unit text CHECK (amount_unit IN ('month','year','once')),
  assignee_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  original_place text,
  note text,
  confirmed_through date,
  ended_on date,
  revision integer NOT NULL DEFAULT 0,
  created_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL,
  deleted_at timestamptz,
  deleted_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CHECK (num_nonnulls(partner_id, counterparty) = 1),
  CHECK (starts_on <= ends_on),
  CHECK ((notice_value IS NULL) = (notice_unit IS NULL)),
  CHECK ((amount IS NULL) = (amount_unit IS NULL)),
  CHECK (
    (renewal = 'open' AND ends_on IS NULL AND renew_months IS NULL AND notice_value IS NULL)
    OR (renewal = 'none' AND ends_on IS NOT NULL AND renew_months IS NULL AND notice_value IS NULL)
    OR (renewal = 'auto' AND ends_on IS NOT NULL AND renew_months IS NOT NULL AND renew_months BETWEEN 1 AND 120)
  )
);

CREATE INDEX contract_assignee_id_deleted_at_idx ON contract(assignee_id, deleted_at);
CREATE INDEX contract_partner_id_idx ON contract(partner_id);

CREATE TABLE contract_document (
  contract_id text NOT NULL REFERENCES contract(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  document_id text NOT NULL REFERENCES document(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  position integer NOT NULL,
  PRIMARY KEY (contract_id, document_id)
);

CREATE INDEX contract_document_document_id_idx ON contract_document(document_id);

CREATE TRIGGER document_id_in_use
AFTER INSERT OR UPDATE OF document_id ON contract_document
FOR EACH ROW EXECUTE FUNCTION ledger_document_in_use('document_id');
