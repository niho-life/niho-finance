BEGIN;
CREATE TABLE "partner_payer_name" (
  "partner_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "match_key" TEXT NOT NULL,
  "last_used_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "partner_payer_name_pkey" PRIMARY KEY ("partner_id", "match_key"),
  CONSTRAINT "partner_payer_name_partner_id_fkey" FOREIGN KEY ("partner_id")
    REFERENCES "partner" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "partner_payer_name_match_key_idx" ON "partner_payer_name" ("match_key");
COMMIT;
