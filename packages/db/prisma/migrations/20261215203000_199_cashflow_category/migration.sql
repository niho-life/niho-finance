CREATE TYPE "cashflow_category" AS ENUM ('operating', 'investing', 'financing', 'other');

ALTER TABLE "account" ADD COLUMN "cashflow_category" "cashflow_category";
