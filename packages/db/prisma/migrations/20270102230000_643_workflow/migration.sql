ALTER TABLE company ADD COLUMN workflow_enabled boolean NOT NULL DEFAULT false;
ALTER TYPE notification_kind ADD VALUE 'workflow_requested';
ALTER TYPE notification_kind ADD VALUE 'workflow_approved';
ALTER TYPE notification_kind ADD VALUE 'workflow_returned';
ALTER TYPE notification_kind ADD VALUE 'workflow_rejected';

CREATE TYPE workflow_status AS ENUM ('draft','pending','approved','returned','rejected','cancelled');
CREATE TYPE workflow_step_status AS ENUM ('waiting','pending','approved','returned','rejected','skipped');

CREATE TABLE workflow_form (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text NOT NULL,
  fields jsonb NOT NULL,
  steps jsonb NOT NULL,
  attachment text NOT NULL CHECK (attachment IN ('none','optional','required')),
  accountant_visible boolean NOT NULL,
  position integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 0
);

CREATE TABLE workflow_request (
  id text PRIMARY KEY,
  no integer,
  form_id text NOT NULL REFERENCES workflow_form(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  applicant_id text NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  title text NOT NULL,
  "values" jsonb NOT NULL,
  snapshot jsonb,
  accountant_visible boolean NOT NULL DEFAULT false,
  amount bigint,
  status workflow_status NOT NULL DEFAULT 'draft',
  round integer NOT NULL DEFAULT 0,
  current_step integer,
  revision integer NOT NULL DEFAULT 0,
  history jsonb NOT NULL,
  submitted_at timestamptz(6),
  decided_at timestamptz(6),
  updated_at timestamptz(6) NOT NULL
);
CREATE UNIQUE INDEX workflow_request_no_key ON workflow_request(no);
CREATE INDEX workflow_request_applicant_id_updated_at_idx ON workflow_request(applicant_id, updated_at);
CREATE INDEX workflow_request_form_id_status_idx ON workflow_request(form_id, status);
CREATE INDEX workflow_request_status_updated_at_idx ON workflow_request(status, updated_at);

CREATE TABLE workflow_step (
  request_id text NOT NULL REFERENCES workflow_request(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  round integer NOT NULL,
  position integer NOT NULL,
  approver_id text REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  status workflow_step_status NOT NULL,
  comment text,
  decided_at timestamptz(6),
  PRIMARY KEY (request_id, round, position)
);
CREATE INDEX workflow_step_approver_id_status_idx ON workflow_step(approver_id,status);

CREATE TABLE workflow_attachment (
  id text PRIMARY KEY,
  request_id text NOT NULL REFERENCES workflow_request(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  mime text NOT NULL,
  encrypted text NOT NULL,
  removed_at timestamptz(6)
);
CREATE INDEX workflow_attachment_request_id_idx ON workflow_attachment(request_id);
