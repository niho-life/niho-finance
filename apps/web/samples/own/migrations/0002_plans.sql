ALTER TABLE visits ADD COLUMN change_id text UNIQUE,
 ADD COLUMN request_key text UNIQUE,
 ADD COLUMN amount bigint;
