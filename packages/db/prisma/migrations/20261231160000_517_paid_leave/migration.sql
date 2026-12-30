ALTER TABLE company ADD COLUMN paid_leave_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN paid_leave_month_day text;
ALTER TABLE attendance_day ADD COLUMN attendance_credit text
  CHECK (attendance_credit IN ('injury', 'shutdown'));

CREATE TABLE leave_grant (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employee(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  base_on date NOT NULL,
  days double precision NOT NULL CHECK ((days > 0 OR (days = 0 AND source = 'statutory')) AND days <= 366 AND days * 2 = trunc(days * 2)),
  statutory_days double precision CHECK (statutory_days BETWEEN 0 AND 20 AND statutory_days * 2 = trunc(statutory_days * 2)),
  expires_on date NOT NULL CHECK (expires_on >= (base_on + interval '2 years')::date - 1),
  source text NOT NULL CHECK (source IN ('statutory','manual','opening')),
  advance boolean NOT NULL DEFAULT false,
  opening_used double precision NOT NULL DEFAULT 0 CHECK (opening_used BETWEEN 0 AND days AND opening_used * 2 = trunc(opening_used * 2)),
  memo text,
  created_by text NOT NULL REFERENCES "app_user"(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  cancelled_by text REFERENCES "app_user"(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  cancel_reason text,
  CHECK (source = 'opening' OR opening_used = 0),
  CHECK (advance = false OR (source = 'manual' AND statutory_days > 0 AND statutory_days < 10)),
  CHECK ((cancelled_at IS NULL AND cancelled_by IS NULL AND cancel_reason IS NULL)
      OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND cancel_reason IS NOT NULL))
);
CREATE INDEX leave_grant_employee_id_base_on_idx ON leave_grant(employee_id, base_on);
CREATE UNIQUE INDEX leave_grant_active_key ON leave_grant(employee_id, base_on) WHERE cancelled_at IS NULL;
