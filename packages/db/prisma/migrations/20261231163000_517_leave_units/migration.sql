ALTER TABLE company ADD COLUMN hourly_leave_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE leave_grant ADD COLUMN day_minutes integer CHECK (day_minutes > 0 AND day_minutes % 60 = 0);

CREATE TABLE special_leave_type (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES company(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  name text NOT NULL,
  paid boolean NOT NULL,
  annual_limit integer CHECK (annual_limit BETWEEN 1 AND 366),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, name)
);

ALTER TABLE attendance_day
  ADD COLUMN leave_minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN leave_day_minutes integer,
  ADD COLUMN special_leave_type_id text REFERENCES special_leave_type(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN special_leave_paid boolean,
  ADD CHECK (leave_minutes >= 0 AND leave_minutes % 60 = 0 AND
    (leave_minutes = 0 OR (leave IS NULL AND leave_day_minutes IS NOT NULL AND
      leave_day_minutes % 60 = 0 AND leave_minutes <= leave_day_minutes))),
  ADD CHECK (special_leave_type_id IS NULL OR (leave IS NOT DISTINCT FROM 'special_leave' AND special_leave_paid IS NOT NULL));

ALTER TABLE leave_request
  ADD COLUMN minutes integer NOT NULL DEFAULT 0,
  ADD COLUMN day_minutes integer,
  ADD COLUMN special_leave_type_id text REFERENCES special_leave_type(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN work_on date,
  ADD COLUMN prior_work_type attendance_day_type,
  ADD COLUMN prior_rest_type attendance_day_type,
  ADD COLUMN holiday_type attendance_day_type,
  ADD CHECK (minutes >= 0 AND minutes % 60 = 0 AND
    (minutes = 0 OR (kind = 'paid' AND unit = 'hour' AND day_minutes IS NOT NULL AND
      day_minutes % 60 = 0 AND minutes <= day_minutes))),
  ADD CHECK ((unit = 'hour') = (minutes > 0)),
  ADD CHECK ((kind = 'special') = (special_leave_type_id IS NOT NULL)),
  ADD CHECK ((kind IN ('swap', 'compensatory')) = (work_on IS NOT NULL));

ALTER TABLE attendance_summary ADD COLUMN worked_leave_minutes integer NOT NULL DEFAULT 0
  CHECK (worked_leave_minutes BETWEEN 0 AND paid_leave_minutes);
