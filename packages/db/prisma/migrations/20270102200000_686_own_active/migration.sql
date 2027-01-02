ALTER TABLE own_release ADD COLUMN active boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX own_release_active_key ON own_release (active) WHERE active;
