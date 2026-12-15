CREATE TYPE "employment_absence_kind" AS ENUM ('maternity', 'childcare', 'caregiving');

CREATE TABLE "employment_absence" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "kind" "employment_absence_kind" NOT NULL,
    "starts_on" DATE NOT NULL,
    "planned_through" DATE NOT NULL,
    "ended_on" DATE,
    "birth_due_on" DATE,
    "birth_on" DATE,
    "worked_on" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "employment_absence_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "employment_absence_employee_id_starts_on_idx" ON "employment_absence"("employee_id", "starts_on");

ALTER TABLE "employment_absence" ADD CONSTRAINT "employment_absence_employee_id_fkey"
    FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
