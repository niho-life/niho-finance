BEGIN;
CREATE TABLE "entry_template" (
  "id" TEXT NOT NULL,
  "name" VARCHAR(60) NOT NULL,
  "body" JSONB NOT NULL,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "entry_template_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "entry_template_active_name_key" ON "entry_template" ("name")
  WHERE "is_active";
COMMIT;
