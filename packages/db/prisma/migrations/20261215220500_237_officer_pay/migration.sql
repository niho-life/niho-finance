CREATE TABLE "officer_terms" (
    "employee_id" TEXT NOT NULL,
    "resolution_on" DATE,
    "reappointed_on" DATE,
    "extraordinary_on" DATE,
    "bonus_planned" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "officer_terms_pkey" PRIMARY KEY ("employee_id")
);

CREATE TABLE "officer_pay_revision" (
    "employee_id" TEXT NOT NULL,
    "first_pay_month" TEXT NOT NULL,
    "decision_on" DATE NOT NULL,
    "amount" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    CONSTRAINT "officer_pay_revision_pkey" PRIMARY KEY ("employee_id", "first_pay_month"),
    CONSTRAINT "officer_pay_revision_amount_check" CHECK ("amount" >= 0),
    CONSTRAINT "officer_pay_revision_reason_check" CHECK ("reason" IN ('regular', 'extraordinary', 'deterioration', 'appointment'))
);

ALTER TABLE "officer_terms" ADD CONSTRAINT "officer_terms_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "officer_pay_revision" ADD CONSTRAINT "officer_pay_revision_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
