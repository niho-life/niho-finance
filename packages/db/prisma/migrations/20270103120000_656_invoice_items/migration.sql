CREATE TABLE invoice_item (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  code text CHECK (code ~ '^[a-zA-Z0-9_-]{1,30}$'),
  unit_price text CHECK (unit_price ~ '^-?[0-9]+(\.[0-9]{1,2})?$'),
  prices_include_tax boolean,
  unit text CHECK (length(unit) <= 20),
  tax_category_code text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL,
  CHECK ((unit_price IS NULL) = (prices_include_tax IS NULL))
);

CREATE UNIQUE INDEX invoice_item_active_name
  ON invoice_item (btrim(normalize(name, NFKC), E' \t\r\n\013\f\ufeff')) WHERE is_active;
CREATE UNIQUE INDEX invoice_item_active_code ON invoice_item (code) WHERE is_active;
