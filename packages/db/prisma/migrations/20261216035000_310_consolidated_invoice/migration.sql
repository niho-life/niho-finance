CREATE TABLE "invoice_source" (
    "invoice_id" TEXT NOT NULL,
    "source_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    CONSTRAINT "invoice_source_pkey" PRIMARY KEY ("invoice_id", "source_id"),
    CONSTRAINT "invoice_source_distinct" CHECK ("invoice_id" <> "source_id" AND "position" BETWEEN 0 AND 49),
    CONSTRAINT "invoice_source_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "invoice_source_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "invoice_source_invoice_id_position_key" ON "invoice_source"("invoice_id", "position");
CREATE INDEX "invoice_source_source_id_idx" ON "invoice_source"("source_id");

CREATE FUNCTION "ledger_invoice_source_immutable"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ledger guard: invoice_source is append-only';
END;
$$;

CREATE TRIGGER "invoice_source_immutable" BEFORE UPDATE OR DELETE ON "invoice_source"
FOR EACH ROW EXECUTE FUNCTION "ledger_invoice_source_immutable"();
CREATE TRIGGER "invoice_source_reject_truncate" BEFORE TRUNCATE ON "invoice_source"
FOR EACH STATEMENT EXECUTE FUNCTION "ledger_reject_truncate"();
