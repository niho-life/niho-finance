CREATE TABLE "scheduled_job_slot" (
  "job_name" VARCHAR(64) NOT NULL,
  "last_slot_at" TIMESTAMPTZ(6) NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "scheduled_job_slot_pkey" PRIMARY KEY ("job_name")
);
