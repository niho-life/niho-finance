ALTER TYPE notification_kind ADD VALUE 'library_comment';

CREATE TABLE library_comment (
 id text PRIMARY KEY,
 item_id text NOT NULL REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 thread_id text REFERENCES library_comment(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 author_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 body varchar(2000) NOT NULL,
 mentions text[] NOT NULL DEFAULT '{}',
 quote varchar(1000),
 before varchar(40),
 after varchar(40),
 created_at timestamptz NOT NULL DEFAULT now(),
 edited_at timestamptz,
 resolved_at timestamptz,
 resolved_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 deleted_at timestamptz,
 deleted_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK (thread_id IS NULL OR num_nonnulls(quote, before, after, resolved_at, resolved_by_id) = 0),
 CHECK (num_nonnulls(quote, before, after) IN (0, 3)),
 CHECK (num_nonnulls(resolved_at, resolved_by_id) IN (0, 2)),
 CHECK (num_nonnulls(deleted_at, deleted_by_id) IN (0, 2)),
 CHECK (deleted_at IS NULL OR (
  body = '' AND num_nonnulls(quote, before, after) = 0 AND cardinality(mentions) = 0
 ))
);

CREATE INDEX library_comment_item_id_created_at_idx ON library_comment(item_id, created_at);
CREATE INDEX library_comment_thread_id_idx ON library_comment(thread_id);
