ALTER TYPE "invoice_doc_type" ADD VALUE 'purchase_order';
ALTER TYPE "invoice_doc_type" ADD VALUE 'payment_notice';
ALTER TABLE "invoice" ADD COLUMN "supplier_details" JSONB;
ALTER TABLE "manual_open_trade" ADD COLUMN "purchase_order_id" TEXT, ADD COLUMN "purchase_order_request_key" TEXT;
CREATE UNIQUE INDEX "manual_open_trade_purchase_order_request_key_key" ON "manual_open_trade"("purchase_order_request_key");
CREATE INDEX "manual_open_trade_purchase_order_id_idx" ON "manual_open_trade"("purchase_order_id");
ALTER TABLE "manual_open_trade" ADD CONSTRAINT "manual_open_trade_purchase_order_id_fkey"
  FOREIGN KEY ("purchase_order_id") REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "manual_open_trade" ADD CONSTRAINT "manual_open_trade_purchase_order_direction"
  CHECK ("purchase_order_id" IS NULL OR "direction" = 'payable');
ALTER TABLE "invoice" DROP CONSTRAINT "invoice_payment_method_check";
ALTER TABLE "invoice" ADD CONSTRAINT "invoice_payment_method_check"
  CHECK ("payment_method" IS NULL OR "payment_method" IN ('bank_transfer', 'direct_debit', 'card')
    OR ("payment_method" = 'cash' AND "doc_type"::text = 'purchase_order'));
