ALTER TABLE deal_stage ADD COLUMN in_outlook boolean NOT NULL DEFAULT false;
UPDATE deal_stage SET in_outlook = true WHERE name = '見積提出' AND kind = 'open';

ALTER TABLE recurring_item ADD COLUMN count_separately boolean NOT NULL DEFAULT false;

ALTER TABLE cash_plan_line ADD COLUMN settled_through text,
  ADD CONSTRAINT cash_plan_line_settled_through_check
  CHECK (settled_through IS NULL OR settled_through ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');
