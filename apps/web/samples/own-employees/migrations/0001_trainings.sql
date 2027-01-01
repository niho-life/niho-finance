CREATE TABLE trainings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id text NOT NULL,
  trained_on date NOT NULL,
  name text NOT NULL,
  expires_on date NOT NULL
);
CREATE INDEX trainings_employee_day ON trainings (employee_id, trained_on DESC, id);
