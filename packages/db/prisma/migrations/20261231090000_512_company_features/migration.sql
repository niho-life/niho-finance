-- 使う機能 (10 §4.9): every existing company keeps what it sees today.
ALTER TABLE "company"
  ADD COLUMN "invoicing_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "payables_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "expense_requests_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "payroll_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "planning_enabled" BOOLEAN NOT NULL DEFAULT true;

-- はじめの手順 (10 §3.1) gains two steps: a company already in the book does not get its card back.
UPDATE "company"
SET "setup_guide" = jsonb_build_object(
  'shownAt', COALESCE("setup_guide" -> 'shownAt', 'null'::jsonb),
  'checked',
  CASE WHEN jsonb_typeof("setup_guide" -> 'checked') = 'object'
    THEN "setup_guide" -> 'checked' ELSE '{}'::jsonb END
  || jsonb_build_object(
    'invoice-account', jsonb_build_object('at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'by', 'system'),
    'payroll-settings', jsonb_build_object('at', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'by', 'system')
  )
);
