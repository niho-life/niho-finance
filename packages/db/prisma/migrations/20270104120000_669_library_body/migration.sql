ALTER TABLE library_item
 DROP CONSTRAINT library_item_kind_check,
 DROP CONSTRAINT library_item_check5,
 ADD CONSTRAINT library_item_kind_check CHECK (kind IN ('folder','file','link','doc','sheet')),
 ADD CONSTRAINT library_item_content_check CHECK (
   (purged_at IS NULL AND char_length(btrim(name)) BETWEEN 1 AND 200 AND char_length(name) <= 200
     AND (kind = 'link') = (url IS NOT NULL)
     AND (kind IN ('file','doc','sheet')) = (current_version_id IS NOT NULL)
     AND (url IS NULL OR url LIKE 'https://%'))
   OR (purged_at IS NOT NULL AND deleted_at IS NOT NULL AND name = '' AND search_text = ''
     AND num_nonnulls(parent_id,note,url,current_version_id,read_scope,edit_scope) = 0)
 );

CREATE TABLE library_body (
 item_id text PRIMARY KEY REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 body jsonb NOT NULL,
 text text NOT NULL DEFAULT '',
 seq integer NOT NULL DEFAULT 0,
 version_seq integer NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL,
 updated_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 editor_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 editor_key text,
 editing_until timestamptz,
 editing_since timestamptz,
 CHECK (seq >= version_seq AND version_seq >= 0),
 CHECK (num_nonnulls(editor_id,editor_key,editing_until,editing_since) IN (0,4))
);

CREATE INDEX library_body_search_idx ON library_body USING gin (lower(normalize(text, NFKC)) gin_trgm_ops);

ALTER TABLE library_version
 ADD COLUMN body jsonb,
 ALTER COLUMN storage_key DROP NOT NULL,
 ALTER COLUMN original_name DROP NOT NULL,
 ALTER COLUMN sha256 DROP NOT NULL,
 ALTER COLUMN mime DROP NOT NULL,
 ALTER COLUMN byte_size DROP NOT NULL,
 ADD CONSTRAINT library_version_content_check CHECK (
   (body IS NULL AND num_nonnulls(storage_key,original_name,sha256,mime,byte_size) = 5)
   OR (num_nonnulls(storage_key,original_name,sha256,mime,byte_size) = 0
       AND (body IS NULL OR jsonb_typeof(body) = 'object'))
 );

CREATE OR REPLACE FUNCTION guard_library_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM library_item WHERE id = OLD.item_id AND purged_at IS NOT NULL)
   AND (
     (OLD.storage_key <> '' AND NEW.storage_key = '' AND NEW.original_name = ''
       AND (to_jsonb(NEW) - 'storage_key' - 'original_name') = (to_jsonb(OLD) - 'storage_key' - 'original_name'))
     OR (OLD.body IS NOT NULL AND NEW.body IS NULL
       AND (to_jsonb(NEW) - 'body') = (to_jsonb(OLD) - 'body'))
   )
 THEN RETURN NEW;
 END IF;
 RAISE EXCEPTION 'library_version is append-only';
END;
$$;

-- A fully redacted version is valid only for a purged item, including on snapshot restore.
CREATE FUNCTION check_library_version_insert() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM library_item WHERE id = NEW.item_id AND (
     (kind = 'file' AND NEW.storage_key IS NOT NULL AND (purged_at IS NOT NULL OR NEW.storage_key <> ''))
     OR (kind IN ('doc','sheet') AND NEW.storage_key IS NULL AND (purged_at IS NOT NULL OR NEW.body IS NOT NULL))
   )
 ) THEN RAISE EXCEPTION 'invalid library version content'; END IF;
 RETURN NEW;
END;
$$;

CREATE TRIGGER library_version_insert BEFORE INSERT ON library_version
FOR EACH ROW EXECUTE FUNCTION check_library_version_insert();

CREATE TABLE library_image (
 id text PRIMARY KEY,
 item_id text NOT NULL REFERENCES library_item(id) ON DELETE RESTRICT ON UPDATE CASCADE,
 storage_key text NOT NULL CHECK (storage_key <> ''),
 mime text NOT NULL CHECK (mime IN ('image/jpeg','image/png','image/webp')),
 byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
 sha256 text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX library_image_item_id_idx ON library_image(item_id);
CREATE INDEX library_image_storage_key_idx ON library_image(storage_key);
CREATE INDEX library_image_created_at_idx ON library_image(created_at);
