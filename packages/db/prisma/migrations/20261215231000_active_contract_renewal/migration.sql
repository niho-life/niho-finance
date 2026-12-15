DROP INDEX "service_contract_renewed_from_id_key";
CREATE UNIQUE INDEX "service_contract_active_renewal_key"
  ON "service_contract" ("renewed_from_id")
  WHERE "cancelled_at" IS NULL AND "renewed_from_id" IS NOT NULL;
