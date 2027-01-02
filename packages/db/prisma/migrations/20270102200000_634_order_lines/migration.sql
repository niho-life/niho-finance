ALTER TABLE deal_order
  ADD COLUMN lines jsonb,
  ADD COLUMN prices_include_tax boolean NOT NULL DEFAULT false,
  ADD COLUMN due_on date;

ALTER TABLE invoice
  ADD COLUMN deal_order_id text REFERENCES deal_order(id) ON DELETE RESTRICT ON UPDATE CASCADE DEFERRABLE,
  ADD CONSTRAINT invoice_deal_order_type CHECK (deal_order_id IS NULL OR doc_type IN ('delivery', 'invoice'));
CREATE INDEX invoice_deal_order_id_idx ON invoice(deal_order_id);
