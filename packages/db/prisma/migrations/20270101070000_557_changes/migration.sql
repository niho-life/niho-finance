CREATE SEQUENCE change_event_position_seq AS bigint;

CREATE TABLE change_event (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  related_id TEXT,
  restricted BOOLEAN NOT NULL,
  transaction_id xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp(),
  position BIGINT
);
CREATE UNIQUE INDEX change_event_position_key ON change_event (position);
CREATE UNIQUE INDEX change_event_transaction_id_name_entity_id_key
  ON change_event (transaction_id, name, entity_id);
CREATE INDEX change_event_created_at_id_idx ON change_event (created_at, id);

CREATE TABLE change_cursor (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation TEXT NOT NULL,
  expired_through BIGINT NOT NULL DEFAULT 0
);
INSERT INTO change_cursor (id, generation) VALUES (1, gen_random_uuid()::text);
