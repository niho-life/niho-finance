CREATE TYPE "PlanningRole" AS ENUM (
    'sales', 'officer_pay', 'salary', 'employer_insurance',
    'other_personnel', 'contract', 'other_expense'
);

ALTER TABLE "account" ADD COLUMN "planning_role" "PlanningRole";
ALTER TABLE "recurring_item" ADD COLUMN "paid_by_payroll" BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE "account" SET "planning_role" = CASE "code"
    WHEN '4090' THEN 'sales'
    WHEN '5200' THEN 'officer_pay'
    WHEN '5210' THEN 'salary'
    WHEN '5220' THEN 'employer_insurance'
    WHEN '5110' THEN 'contract'
    WHEN '5490' THEN 'other_expense'
END::"PlanningRole"
WHERE "code" IN ('4090', '5200', '5210', '5220', '5110', '5490');

ALTER TABLE "cash_plan_version" DROP CONSTRAINT "cash_plan_version_kind_check";
ALTER TABLE "cash_plan_version" ADD CONSTRAINT "cash_plan_version_kind_check"
    CHECK ("kind" IN ('close', 'budget', 'month_start'));
CREATE UNIQUE INDEX "cash_plan_version_month_start_once"
    ON "cash_plan_version" ("plan_id", "key") WHERE "kind" = 'month_start';
