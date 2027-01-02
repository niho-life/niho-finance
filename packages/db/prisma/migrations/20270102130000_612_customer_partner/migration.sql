ALTER TABLE "customer" ADD COLUMN "partner_id" TEXT;
CREATE UNIQUE INDEX "customer_partner_id_key" ON "customer"("partner_id");
ALTER TABLE "customer" ADD CONSTRAINT "customer_partner_id_fkey"
  FOREIGN KEY ("partner_id") REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
