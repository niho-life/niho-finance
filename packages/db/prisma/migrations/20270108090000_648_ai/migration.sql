ALTER TABLE company ADD COLUMN ai_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN ai_areas text[] NOT NULL DEFAULT '{}',
  ADD COLUMN ai_customers_confirmed_at timestamptz(6);
ALTER TABLE app_user ADD COLUMN ai_access boolean NOT NULL DEFAULT false;

CREATE TABLE ai_connection (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  client text NOT NULL,
  resource text NOT NULL,
  areas text[] NOT NULL,
  connected_at timestamptz(6),
  last_used_at timestamptz(6),
  usage_day date,
  daily_count integer NOT NULL DEFAULT 0,
  pair_used boolean NOT NULL DEFAULT false,
  previous_refresh_hash text,
  revoked_at timestamptz(6),
  revoked_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  reason text
);
CREATE INDEX ai_connection_user_id_client_idx ON ai_connection(user_id, client);
CREATE TABLE ai_token (
  hash text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('code','access','refresh')),
  connection_id text NOT NULL REFERENCES ai_connection(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  expires_at timestamptz(6) NOT NULL,
  used_at timestamptz(6),
  challenge text,
  redirect_uri text,
  CHECK ((kind = 'code') = (challenge IS NOT NULL) AND (kind = 'code') = (redirect_uri IS NOT NULL))
);
CREATE INDEX ai_token_connection_id_kind_idx ON ai_token(connection_id, kind);
CREATE INDEX ai_token_expires_at_idx ON ai_token(expires_at);
CREATE UNIQUE INDEX ai_token_live_pair ON ai_token(connection_id, kind)
  WHERE kind <> 'code' AND used_at IS NULL;
