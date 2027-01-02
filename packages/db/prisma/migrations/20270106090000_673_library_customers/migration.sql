ALTER TABLE library_item
 ADD COLUMN customer_id text REFERENCES customer(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD COLUMN deal_id text REFERENCES deal(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 ADD COLUMN customer_root boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT library_item_customer_root_check CHECK (
  NOT customer_root OR (kind = 'folder' AND parent_id IS NULL AND read_scope IS NOT DISTINCT FROM 'customers'
   AND customer_id IS NULL AND deal_id IS NULL)
 ),
 ADD CONSTRAINT library_item_customer_folder_check CHECK (
  num_nonnulls(customer_id, deal_id) = 0 OR
  (kind = 'folder' AND num_nonnulls(customer_id, deal_id) = 1)
 ),
 DROP CONSTRAINT library_item_read_scope_check,
 ADD CONSTRAINT library_item_read_scope_check CHECK (read_scope IN ('all','office','people','customers'));

CREATE UNIQUE INDEX library_item_customer_id_key ON library_item(customer_id);
CREATE UNIQUE INDEX library_item_deal_id_key ON library_item(deal_id);
CREATE UNIQUE INDEX library_item_customers_root_key ON library_item(customer_root)
 WHERE customer_root;

CREATE TABLE library_link (
 id text PRIMARY KEY,
 item_id text NOT NULL REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 customer_id text REFERENCES customer(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 deal_id text REFERENCES deal(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (num_nonnulls(customer_id, deal_id) = 1)
);

CREATE UNIQUE INDEX library_link_item_id_customer_id_key ON library_link(item_id, customer_id);
CREATE UNIQUE INDEX library_link_item_id_deal_id_key ON library_link(item_id, deal_id);
CREATE INDEX library_link_customer_id_idx ON library_link(customer_id);
CREATE INDEX library_link_deal_id_idx ON library_link(deal_id);
