ALTER TABLE company ADD COLUMN library_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE library_item (
 id text PRIMARY KEY,
 kind text NOT NULL CHECK (kind IN ('folder','file','link')),
 parent_id text REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 name text NOT NULL,
 note text CHECK (char_length(note) <= 2000),
 url text,
 current_version_id text,
 read_scope text CHECK (read_scope IN ('all','office','people')),
 edit_scope text CHECK (edit_scope IN ('readers','office','people')),
 search_text text NOT NULL,
 revision integer NOT NULL DEFAULT 0,
 created_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 updated_at timestamptz NOT NULL,
 deleted_at timestamptz,
 deleted_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 trash_root_id text,
 trash_setting jsonb CHECK (trash_setting IS NULL OR (deleted_at IS NOT NULL AND purged_at IS NULL)),
 purged_at timestamptz,
 purged_by_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK (parent_id <> id),
 CHECK ((read_scope IS NULL) = (edit_scope IS NULL)),
 CHECK ((deleted_at IS NULL) = (trash_root_id IS NULL) AND (deleted_at IS NULL) = (deleted_by_id IS NULL)),
 CHECK ((purged_at IS NULL) = (purged_by_id IS NULL)),
 CHECK (
   (purged_at IS NULL AND char_length(btrim(name)) BETWEEN 1 AND 200 AND char_length(name) <= 200
     AND (kind = 'link') = (url IS NOT NULL) AND (kind = 'file') = (current_version_id IS NOT NULL)
     AND (url IS NULL OR url LIKE 'https://%'))
   OR (purged_at IS NOT NULL AND deleted_at IS NOT NULL AND name = '' AND search_text = ''
     AND num_nonnulls(parent_id,note,url,current_version_id,read_scope,edit_scope) = 0)
 )
);

CREATE INDEX library_item_parent_id_deleted_at_idx ON library_item(parent_id, deleted_at);
CREATE INDEX library_item_trash_root_id_idx ON library_item(trash_root_id);
CREATE INDEX library_item_search_idx ON library_item USING gin (lower(normalize(search_text, NFKC)) gin_trgm_ops);

CREATE TABLE library_version (
 id text PRIMARY KEY,
 item_id text NOT NULL REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 no integer NOT NULL CHECK (no > 0),
 storage_key text NOT NULL,
 sha256 text NOT NULL,
 mime text NOT NULL,
 byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 52428800),
 original_name text NOT NULL,
 created_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 restored_from_id text REFERENCES library_version(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 CHECK ((storage_key = '') = (original_name = ''))
);

CREATE UNIQUE INDEX library_version_item_id_no_key ON library_version(item_id, no);
CREATE INDEX library_version_storage_key_idx ON library_version(storage_key);

CREATE FUNCTION guard_library_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'UPDATE' AND OLD.storage_key <> '' AND NEW.storage_key = '' AND NEW.original_name = ''
   AND (to_jsonb(NEW) - 'storage_key' - 'original_name') = (to_jsonb(OLD) - 'storage_key' - 'original_name')
   AND EXISTS (SELECT 1 FROM library_item WHERE id = OLD.item_id AND purged_at IS NOT NULL)
 THEN RETURN NEW;
 END IF;
 RAISE EXCEPTION 'library_version is append-only';
END;
$$;

CREATE TRIGGER library_version_guard BEFORE UPDATE OR DELETE ON library_version
FOR EACH ROW EXECUTE FUNCTION guard_library_version();

CREATE TABLE library_member (
 item_id text NOT NULL REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 user_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 can_edit boolean NOT NULL,
 PRIMARY KEY (item_id,user_id)
);

-- A reservation belongs to its uploader. A null uploader is a durable deletion request.
CREATE TABLE library_pending (
 storage_key text PRIMARY KEY,
 uploader_id text,
 created_at timestamptz NOT NULL DEFAULT now()
);
