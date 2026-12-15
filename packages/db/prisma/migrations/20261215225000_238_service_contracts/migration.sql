ALTER TABLE "partner" ADD COLUMN "is_specified_contractor" BOOLEAN;

CREATE TABLE "service_contract" (
  "id" TEXT PRIMARY KEY,
  "partner_id" TEXT NOT NULL REFERENCES "partner"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "contract_document_id" TEXT NOT NULL REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "renewed_from_id" TEXT REFERENCES "service_contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "work" TEXT NOT NULL,
  "agreed_on" DATE NOT NULL,
  "starts_on" DATE NOT NULL,
  "ends_on" DATE NOT NULL CHECK ("ends_on" >= "starts_on"),
  "continuous_from" DATE NOT NULL,
  "termination_on" DATE,
  "renewal" TEXT NOT NULL DEFAULT 'undecided' CHECK ("renewal" IN ('undecided', 'renew', 'end')),
  "compensation_kind" TEXT NOT NULL CHECK ("compensation_kind" IN ('monthly', 'delivery', 'hourly')),
  "rate" BIGINT NOT NULL CHECK ("rate" > 0),
  "receipt_day" INTEGER NOT NULL CHECK ("receipt_day" BETWEEN 1 AND 31),
  "receipt_place" TEXT,
  "inspection_required" BOOLEAN NOT NULL,
  "inspection_condition" TEXT,
  "closing_day" INTEGER NOT NULL CHECK ("closing_day" BETWEEN 1 AND 31),
  "due_months" INTEGER NOT NULL CHECK ("due_months" BETWEEN 0 AND 3),
  "due_day" INTEGER NOT NULL CHECK ("due_day" BETWEEN 1 AND 31),
  "fee_kind" TEXT NOT NULL CHECK ("fee_kind" IN ('none', 'unknown', 'creative', 'professional', 'judicial_scrivener')),
  "subject" BOOLEAN NOT NULL,
  "cancelled_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL
);

CREATE UNIQUE INDEX "service_contract_renewed_from_id_key" ON "service_contract"("renewed_from_id");
CREATE INDEX "service_contract_partner_id_idx" ON "service_contract"("partner_id");

CREATE TABLE "contract_notice" (
  "id" TEXT PRIMARY KEY,
  "contract_id" TEXT NOT NULL REFERENCES "service_contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "document_id" TEXT REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('disclosure', 'notice', 'exempt')),
  "recorded_on" DATE NOT NULL,
  "end_on" DATE,
  "method" TEXT,
  "reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "contract_notice_contract_id_kind_idx" ON "contract_notice"("contract_id", "kind");

CREATE TABLE "contract_installment" (
  "id" TEXT PRIMARY KEY,
  "contract_id" TEXT NOT NULL REFERENCES "service_contract"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "monthly_key" TEXT,
  "planned_on" DATE NOT NULL,
  "due_on" DATE NOT NULL,
  "planned_amount" BIGINT NOT NULL CHECK ("planned_amount" > 0),
  "received_on" DATE,
  "actual_amount" BIGINT CHECK ("actual_amount" > 0),
  "minutes" INTEGER CHECK ("minutes" > 0),
  "payable_document_id" TEXT REFERENCES "document"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "contract_installment_payable_document_id_key" ON "contract_installment"("payable_document_id");
CREATE UNIQUE INDEX "contract_installment_contract_id_monthly_key_key" ON "contract_installment"("contract_id", "monthly_key");
CREATE INDEX "contract_installment_due_on_idx" ON "contract_installment"("due_on");
