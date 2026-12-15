CREATE TABLE "retirement_payment" (
    "id" TEXT NOT NULL,
    "employee_id" TEXT NOT NULL,
    "journal_entry_id" TEXT NOT NULL,
    "paid_on" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "income_tax" BIGINT NOT NULL,
    "municipal_tax" BIGINT NOT NULL,
    "prefectural_tax" BIGINT NOT NULL,
    "withholding_special_due" BOOLEAN NOT NULL,
    "encrypted" TEXT NOT NULL,
    CONSTRAINT "retirement_payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "retirement_payment_amounts_check" CHECK ("amount" > 0 AND "income_tax" >= 0 AND "municipal_tax" >= 0 AND "prefectural_tax" >= 0 AND "amount" >= "income_tax" + "municipal_tax" + "prefectural_tax"),
    CONSTRAINT "retirement_payment_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "retirement_payment_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "retirement_payment_journal_entry_id_key" ON "retirement_payment"("journal_entry_id");
CREATE INDEX "retirement_payment_employee_id_idx" ON "retirement_payment"("employee_id");
CREATE INDEX "retirement_payment_paid_on_idx" ON "retirement_payment"("paid_on");
