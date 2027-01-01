CREATE TABLE webhook_endpoint (
  integration_id text PRIMARY KEY REFERENCES integration(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  url text,
  names text[] NOT NULL,
  secret text,
  previous_secret text,
  previous_until timestamptz,
  enabled boolean NOT NULL,
  position bigint NOT NULL,
  start_position bigint NOT NULL,
  CHECK (position >= start_position),
  CHECK (NOT enabled OR (url IS NOT NULL AND secret IS NOT NULL))
);

CREATE TABLE webhook_delivery (
  id text PRIMARY KEY,
  endpoint_id text NOT NULL REFERENCES webhook_endpoint(integration_id) ON DELETE RESTRICT ON UPDATE CASCADE,
  change_id text NOT NULL,
  position bigint NOT NULL,
  name text NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  related_id text,
  restricted boolean NOT NULL,
  occurred_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'sending', 'sent', 'stopped')),
  next_at timestamptz NOT NULL DEFAULT now(),
  attempted_at timestamptz,
  result text,
  token text,
  CHECK ((state = 'sending') = (token IS NOT NULL))
);
CREATE UNIQUE INDEX webhook_delivery_endpoint_id_change_id_key ON webhook_delivery(endpoint_id, change_id);
CREATE INDEX webhook_delivery_state_next_at_position_idx ON webhook_delivery(state, next_at, position);
CREATE INDEX webhook_delivery_endpoint_id_position_idx ON webhook_delivery(endpoint_id, position);
