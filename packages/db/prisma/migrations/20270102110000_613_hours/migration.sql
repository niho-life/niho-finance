ALTER TABLE company ADD COLUMN hours_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN hours_closed_through DATE CHECK (EXTRACT(DAY FROM hours_closed_through + 1) = 1);

CREATE TABLE work_category (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX work_category_active_name ON work_category(name) WHERE is_active;

CREATE TABLE work_hour (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  work_date DATE NOT NULL,
  deal_id TEXT REFERENCES deal(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  category_id TEXT REFERENCES work_category(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  note TEXT CHECK (char_length(note) <= 200),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  deleted_at TIMESTAMPTZ(6),
  CHECK (num_nonnulls(deal_id,category_id) = 1)
);
CREATE UNIQUE INDEX work_hour_user_id_work_date_deal_id_key ON work_hour(user_id,work_date,deal_id);
CREATE UNIQUE INDEX work_hour_user_id_work_date_category_id_key ON work_hour(user_id,work_date,category_id);
CREATE INDEX work_hour_deal_id_idx ON work_hour(deal_id);
CREATE INDEX work_hour_work_date_idx ON work_hour(work_date);

CREATE TABLE work_hour_day (
  user_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  work_date DATE NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(user_id,work_date)
);

CREATE TABLE hour_rate (
  id TEXT PRIMARY KEY,
  from_month DATE NOT NULL CHECK (EXTRACT(DAY FROM from_month) = 1),
  amount BIGINT NOT NULL CHECK (amount >= 1),
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  deleted_at TIMESTAMPTZ(6)
);
CREATE UNIQUE INDEX hour_rate_active_month ON hour_rate(from_month) WHERE deleted_at IS NULL;

CREATE TABLE deal_hours (
  deal_id TEXT PRIMARY KEY REFERENCES deal(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  is_open BOOLEAN,
  planned_minutes INTEGER CHECK (planned_minutes >= 0),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by_id TEXT NOT NULL REFERENCES app_user(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  deleted_at TIMESTAMPTZ(6)
);
