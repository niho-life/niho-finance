CREATE TABLE "receipt_delivery" (
    "receipt_id" TEXT NOT NULL,
    "status" "invoice_mail_attempt_status" NOT NULL,
    "attempt_key" TEXT,
    "attempted_at" TIMESTAMPTZ(6),
    "sent_at" TIMESTAMPTZ(6),
    "sent_to" TEXT,
    CONSTRAINT "receipt_delivery_pkey" PRIMARY KEY ("receipt_id"),
    CONSTRAINT "receipt_delivery_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "receipt_delivery_sent_fields" CHECK (("sent_at" IS NOT NULL) = ("status" = 'succeeded')),
    CONSTRAINT "receipt_delivery_attempt_fields" CHECK (("attempt_key" IS NULL) = ("attempted_at" IS NULL))
);
