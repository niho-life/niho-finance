CREATE TYPE "ShortTimeCategory" AS ENUM ('regular', 'partTime', 'specified');
CREATE TYPE "CommuteMethod" AS ENUM ('unset', 'transit', 'vehicle', 'both');

ALTER TABLE "employee"
  ADD COLUMN "short_time" "ShortTimeCategory" NOT NULL DEFAULT 'regular',
  ADD COLUMN "commute_method" "CommuteMethod" NOT NULL DEFAULT 'unset',
  ADD COLUMN "commute_km" DECIMAL(8,3) NOT NULL DEFAULT 0,
  ADD COLUMN "commute_fare" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "commute_parking" BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN "commute_toll" BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT "employee_commute_check" CHECK (
    "commute_km" >= 0 AND "commute_fare" >= 0 AND "commute_parking" >= 0 AND "commute_toll" >= 0
    AND ("commute_method" IN ('transit','both') OR "commute_fare" = 0)
    AND ("commute_method" IN ('vehicle','both') OR ("commute_km" = 0 AND "commute_parking" = 0 AND "commute_toll" = 0))
  );

CREATE TABLE "assessment_days" (
  "employee_id" TEXT NOT NULL,
  "pay_month" TEXT NOT NULL CHECK ("pay_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  "days" DECIMAL(3,1) NOT NULL CHECK ("days" BETWEEN 0 AND 31 AND "days" * 2 = trunc("days" * 2)),
  "prorated" BOOLEAN,
  "unpaid" BOOLEAN NOT NULL DEFAULT false,
  CHECK (NOT "unpaid" OR ("days" = 0 AND "prorated" IS NULL)),
  PRIMARY KEY ("employee_id", "pay_month"),
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "revision_notice" (
  "employee_id" TEXT NOT NULL,
  "year" INTEGER NOT NULL CHECK ("year" BETWEEN 2000 AND 9998),
  "month" INTEGER CHECK ("month" IN (8,9)),
  PRIMARY KEY ("employee_id", "year"),
  FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
