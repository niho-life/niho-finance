CREATE TABLE visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id text NOT NULL,
  visited_on date NOT NULL,
  memo text NOT NULL
);
CREATE INDEX visits_partner_day ON visits (partner_id, visited_on DESC, id);
