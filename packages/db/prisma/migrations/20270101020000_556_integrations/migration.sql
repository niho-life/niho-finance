-- 外部連携 (27-platform §5): 連携先, their keys, the writes they sent and the numbers they use.
ALTER TABLE "company" ADD COLUMN "external_api_enabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "integration" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "scopes" TEXT[],
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "integration_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "integration_key" (
  "id" TEXT NOT NULL,
  "integration_id" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "sha256" TEXT NOT NULL,
  "created_by" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_used_at" TIMESTAMPTZ(6),
  "revoked_at" TIMESTAMPTZ(6),
  CONSTRAINT "integration_key_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "integration_key_integration_id_fkey" FOREIGN KEY ("integration_id")
    REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "integration_key_sha256_key" ON "integration_key"("sha256");
CREATE INDEX "integration_key_integration_id_idx" ON "integration_key"("integration_id");

CREATE TABLE "integration_request" (
  "id" TEXT NOT NULL,
  "integration_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "operation" TEXT NOT NULL,
  "request_sha256" TEXT NOT NULL,
  "entity" TEXT,
  "entity_id" TEXT,
  "status" INTEGER,
  "response" JSONB,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "integration_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "integration_request_integration_id_fkey" FOREIGN KEY ("integration_id")
    REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "integration_request_integration_id_idempotency_key_key"
  ON "integration_request"("integration_id", "idempotency_key");
-- What the daily job still has to erase.
CREATE INDEX "integration_request_response_idx" ON "integration_request"("created_at")
  WHERE "response" IS NOT NULL;

-- A request may fill its own row once. Afterwards the row stays as it is, except that the response
-- can be erased: a request that comes back much later must still find it.
CREATE FUNCTION "integration_request_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger guard: integration_request % cannot be deleted', OLD."id";
  END IF;
  IF (to_jsonb(NEW) - 'entity' - 'entity_id' - 'status' - 'response')
       IS DISTINCT FROM (to_jsonb(OLD) - 'entity' - 'entity_id' - 'status' - 'response')
     OR (OLD."status" IS NOT NULL AND (
       (NEW."entity", NEW."entity_id", NEW."status")
         IS DISTINCT FROM (OLD."entity", OLD."entity_id", OLD."status")
       OR NEW."response" IS NOT NULL
     )) THEN
    RAISE EXCEPTION 'ledger guard: integration_request % is already answered (only its response can be erased)',
      OLD."id";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "integration_request_guard"
  BEFORE UPDATE OR DELETE ON "integration_request"
  FOR EACH ROW EXECUTE FUNCTION "integration_request_guard"();

CREATE TRIGGER "integration_request_reject_truncate"
  BEFORE TRUNCATE ON "integration_request"
  FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();

CREATE TABLE "external_reference" (
  "id" TEXT NOT NULL,
  "integration_id" TEXT NOT NULL,
  "entity" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "removed_at" TIMESTAMPTZ(6),
  CONSTRAINT "external_reference_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "external_reference_integration_id_fkey" FOREIGN KEY ("integration_id")
    REFERENCES "integration"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "external_reference_entity_entity_id_idx" ON "external_reference"("entity", "entity_id");
-- A number belongs to one thing, and a thing has one number, per 連携先. Removed ones stay as history.
CREATE UNIQUE INDEX "external_reference_active_external_id"
  ON "external_reference"("integration_id", "entity", "external_id") WHERE "removed_at" IS NULL;
CREATE UNIQUE INDEX "external_reference_active_entity_id"
  ON "external_reference"("integration_id", "entity", "entity_id") WHERE "removed_at" IS NULL;
