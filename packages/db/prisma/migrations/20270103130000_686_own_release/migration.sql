CREATE TABLE own_release (
  hash text PRIMARY KEY,
  manifest jsonb NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  approved_rows jsonb,
  approved_by text,
  approved_at timestamptz,
  payroll boolean NOT NULL,
  active boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX own_release_active_key ON own_release (active) WHERE active;
