CREATE TABLE "payable_withholding" (
  "registration_entry_id" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "base_amount" BIGINT NOT NULL CHECK ("base_amount" >= 0),
  "override_tax" BIGINT CHECK ("override_tax" >= 0),
  "special_due" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "payable_withholding_pkey" PRIMARY KEY ("registration_entry_id"),
  CONSTRAINT "payable_withholding_registration_entry_id_fkey" FOREIGN KEY ("registration_entry_id")
    REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "payable_withholding_kind_check"
    CHECK ("kind" IN ('none', 'unknown', 'creative', 'professional', 'judicial_scrivener'))
);

CREATE TABLE "fee_withholding_payment" (
  "entry_id" TEXT NOT NULL,
  "registration_entry_id" TEXT NOT NULL,
  "calendar_item_id" TEXT NOT NULL,
  "amount" BIGINT NOT NULL CHECK ("amount" > 0),
  CONSTRAINT "fee_withholding_payment_pkey" PRIMARY KEY ("entry_id"),
  CONSTRAINT "fee_withholding_payment_entry_id_fkey" FOREIGN KEY ("entry_id")
    REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fee_withholding_payment_registration_entry_id_fkey" FOREIGN KEY ("registration_entry_id")
    REFERENCES "payable_withholding"("registration_entry_id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "fee_withholding_payment_calendar_item_id_fkey" FOREIGN KEY ("calendar_item_id")
    REFERENCES "calendar_item"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "fee_withholding_payment_registration_entry_id_idx" ON "fee_withholding_payment"("registration_entry_id");
CREATE INDEX "fee_withholding_payment_calendar_item_id_idx" ON "fee_withholding_payment"("calendar_item_id");
