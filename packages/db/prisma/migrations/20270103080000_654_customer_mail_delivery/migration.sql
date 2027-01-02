ALTER TABLE company ADD COLUMN customer_reply_to text;
CREATE TABLE customer_mail_delivery (
  id uuid PRIMARY KEY,
  invoice_id text REFERENCES invoice(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  receipt_id text REFERENCES receipt(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  message_id text UNIQUE,
  "to" text[] NOT NULL,
  cc text[] NOT NULL,
  sent_at timestamptz(6),
  failed_at timestamptz(6),
  failed_to text[] NOT NULL,
  reasons text[] NOT NULL,
  resolved_at timestamptz(6),
  CHECK (num_nonnulls(invoice_id, receipt_id) = 1),
  CHECK (cardinality(failed_to) = cardinality(reasons)),
  CHECK (failed_to <@ ("to" || cc))
);
CREATE INDEX customer_mail_delivery_invoice_id_idx ON customer_mail_delivery(invoice_id);
CREATE INDEX customer_mail_delivery_receipt_id_idx ON customer_mail_delivery(receipt_id);
CREATE INDEX customer_mail_delivery_failed_at_idx ON customer_mail_delivery(failed_at);

-- A reviewed retry after a return keeps the original delivery date during the new attempt.
ALTER TABLE receipt_delivery DROP CONSTRAINT receipt_delivery_sent_fields,
  ADD CONSTRAINT receipt_delivery_sent_fields CHECK (
    (status = 'succeeded' AND sent_at IS NOT NULL)
    OR status IN ('processing', 'uncertain')
    OR (status = 'failed' AND sent_at IS NULL)
  );
