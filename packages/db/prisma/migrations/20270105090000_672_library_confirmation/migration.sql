ALTER TYPE notification_kind ADD VALUE 'library_confirmation';

CREATE UNIQUE INDEX library_version_item_id_id_key ON library_version(item_id, id);

CREATE TABLE library_confirmation_request (
 id text PRIMARY KEY,
 item_id text NOT NULL REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 version_id text NOT NULL,
 audience text NOT NULL CHECK (audience IN ('readers','selected')),
 due_on date,
 created_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 ended_at timestamptz,
 ended_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 remaining jsonb,
 reminded_on date,
 FOREIGN KEY (item_id, version_id) REFERENCES library_version(item_id, id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK (num_nonnulls(ended_at, ended_by_id, remaining) IN (0,3)),
 CHECK (remaining IS NULL OR jsonb_typeof(remaining) = 'array')
);

CREATE UNIQUE INDEX library_confirmation_request_active_key ON library_confirmation_request(item_id)
 WHERE ended_at IS NULL;
CREATE INDEX library_confirmation_request_item_id_created_at_idx ON library_confirmation_request(item_id, created_at);

CREATE TABLE library_confirmation_target (
 request_id text NOT NULL REFERENCES library_confirmation_request(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 user_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 PRIMARY KEY (request_id, user_id)
);

CREATE TABLE library_confirmation (
 request_id text NOT NULL REFERENCES library_confirmation_request(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 user_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 version_id text NOT NULL REFERENCES library_version(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 confirmed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (request_id, user_id)
);

CREATE FUNCTION guard_library_confirmation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'library_confirmation is append-only';
END;
$$;

CREATE TRIGGER library_confirmation_guard BEFORE UPDATE OR DELETE ON library_confirmation
FOR EACH ROW EXECUTE FUNCTION guard_library_confirmation();
