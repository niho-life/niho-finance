ALTER TYPE notification_kind ADD VALUE 'leave_request_requested';
ALTER TYPE notification_kind ADD VALUE 'leave_request_approved';
ALTER TYPE notification_kind ADD VALUE 'leave_request_returned';
ALTER TABLE payroll_run ADD COLUMN leave_balances jsonb;

CREATE TYPE leave_request_status AS ENUM ('pending', 'approved', 'returned', 'withdrawn', 'cancelled');
CREATE TABLE leave_request (
  id text PRIMARY KEY,
  employee_id text NOT NULL REFERENCES employee(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind text NOT NULL,
  unit text NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  dates date[] NOT NULL,
  reason text,
  cancel_of text REFERENCES leave_request(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status leave_request_status NOT NULL DEFAULT 'pending',
  requested_by text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  approver_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  approval_skipped boolean NOT NULL DEFAULT false,
  history jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL,
  CHECK (starts_on <= ends_on AND cardinality(dates) > 0 AND starts_on <= ALL(dates) AND ends_on >= ALL(dates)),
  CHECK (approver_id IS DISTINCT FROM requested_by AND approval_skipped = (approver_id IS NULL))
);
CREATE INDEX leave_request_employee_id_status_idx ON leave_request(employee_id, status);
CREATE INDEX leave_request_approver_id_status_idx ON leave_request(approver_id, status);
CREATE INDEX leave_request_cancel_of_idx ON leave_request(cancel_of);
CREATE UNIQUE INDEX leave_request_pending_cancel_key ON leave_request(cancel_of) WHERE status = 'pending';
