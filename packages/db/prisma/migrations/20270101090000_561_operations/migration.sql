ALTER TABLE attendance_punch
  ALTER COLUMN created_by DROP NOT NULL,
  ADD COLUMN integration_id text,
  ADD COLUMN received_at timestamptz(6),
  ADD CONSTRAINT attendance_punch_integration_id_fkey FOREIGN KEY (integration_id)
    REFERENCES integration(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT attendance_punch_actor_check CHECK (
    (created_by IS NOT NULL AND integration_id IS NULL AND received_at IS NULL)
    OR (created_by IS NULL AND integration_id IS NOT NULL AND received_at IS NOT NULL)
  );

ALTER TABLE attendance_day
  ALTER COLUMN updated_by DROP NOT NULL,
  ADD COLUMN integration_id text,
  ADD CONSTRAINT attendance_day_integration_id_fkey FOREIGN KEY (integration_id)
    REFERENCES integration(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT attendance_day_actor_check CHECK ((updated_by IS NULL) <> (integration_id IS NULL));
