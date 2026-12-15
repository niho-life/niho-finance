CREATE TYPE "employee_onboarding_status" AS ENUM ('requested', 'draft', 'submitted', 'returned', 'imported');

CREATE TABLE "employee_profile" (
    "employee_id" TEXT NOT NULL,
    "employment_type" TEXT NOT NULL,
    "default_segment_id" TEXT,
    "address_encrypted" TEXT,
    "address_municipality" TEXT,
    "bank_encrypted" TEXT,
    "bank_masked" TEXT,
    "details_encrypted" TEXT,
    "resident_tax_start" TEXT,
    "resident_tax_amount" BIGINT,
    "electronic_consent_at" TIMESTAMPTZ(6),
    "checklist" JSONB NOT NULL,
    CONSTRAINT "employee_profile_pkey" PRIMARY KEY ("employee_id")
);

CREATE TABLE "employee_address_year" (
    "employee_id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "municipality" TEXT NOT NULL,
    "address_encrypted" TEXT NOT NULL,
    CONSTRAINT "employee_address_year_pkey" PRIMARY KEY ("employee_id", "year")
);

CREATE TABLE "employee_onboarding" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT,
    "user_id" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "hired_on" DATE NOT NULL,
    "worker_kind" "employee_kind" NOT NULL,
    "status" "employee_onboarding_status" NOT NULL DEFAULT 'requested',
    "step" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "draft_encrypted" TEXT,
    "return_encrypted" TEXT,
    "return_step" INTEGER,
    "submitted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "employee_onboarding_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "employee_onboarding_step_check" CHECK ("step" BETWEEN 0 AND 5 AND ("return_step" IS NULL OR "return_step" BETWEEN 0 AND 5))
);

CREATE INDEX "employee_profile_default_segment_id_idx" ON "employee_profile"("default_segment_id");
CREATE UNIQUE INDEX "employee_onboarding_employee_id_key" ON "employee_onboarding"("employee_id");
CREATE UNIQUE INDEX "employee_onboarding_user_id_key" ON "employee_onboarding"("user_id");
CREATE INDEX "employee_onboarding_status_created_at_idx" ON "employee_onboarding"("status", "created_at");

ALTER TABLE "employee_profile" ADD CONSTRAINT "employee_profile_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_profile" ADD CONSTRAINT "employee_profile_default_segment_id_fkey" FOREIGN KEY ("default_segment_id") REFERENCES "segment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_address_year" ADD CONSTRAINT "employee_address_year_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_onboarding" ADD CONSTRAINT "employee_onboarding_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "employee_onboarding" ADD CONSTRAINT "employee_onboarding_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "employee_onboarding_attachment" (
    "onboarding_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "media_type" TEXT NOT NULL,
    "encrypted" TEXT NOT NULL,
    CONSTRAINT "employee_onboarding_attachment_pkey" PRIMARY KEY ("onboarding_id", "kind")
);

ALTER TABLE "employee_onboarding_attachment" ADD CONSTRAINT "employee_onboarding_attachment_onboarding_id_fkey" FOREIGN KEY ("onboarding_id") REFERENCES "employee_onboarding"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
