CREATE TYPE "expense_report_status" AS ENUM ('draft', 'pending', 'returned', 'payable', 'paid', 'rejected', 'void');
CREATE TABLE "expense_report" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "claimant_id" TEXT NOT NULL REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "approver_id" TEXT REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "segment_id" TEXT REFERENCES "segment"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "title" TEXT NOT NULL,
    "comment" TEXT,
    "lines" JSONB NOT NULL,
    "history" JSONB NOT NULL,
    "status" "expense_report_status" NOT NULL DEFAULT 'draft',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CHECK ("approver_id" <> "claimant_id"),
    CHECK ("status" NOT IN ('pending', 'payable', 'paid', 'rejected', 'returned') OR "approver_id" IS NOT NULL),
    CHECK (jsonb_typeof("lines") = 'array' AND jsonb_typeof("history") = 'array')
);
CREATE INDEX "expense_report_claimant_id_updated_at_idx" ON "expense_report"("claimant_id", "updated_at");
CREATE INDEX "expense_report_approver_id_status_idx" ON "expense_report"("approver_id", "status");
ALTER TABLE "expense_claim" ADD COLUMN "report_id" TEXT REFERENCES "expense_report"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "expense_claim_report_id_idx" ON "expense_claim"("report_id");
CREATE FUNCTION reject_expense_claim_report_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.report_id IS DISTINCT FROM NEW.report_id THEN
        RAISE EXCEPTION 'Expense claim report cannot be changed';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER expense_claim_report_immutable BEFORE UPDATE ON "expense_claim"
    FOR EACH ROW EXECUTE FUNCTION reject_expense_claim_report_change();

CREATE FUNCTION deny_expense_report_removal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Expense reports cannot be removed';
END;
$$;
CREATE TRIGGER expense_report_no_delete BEFORE DELETE ON "expense_report"
    FOR EACH ROW EXECUTE FUNCTION deny_expense_report_removal();
CREATE TRIGGER expense_report_no_truncate BEFORE TRUNCATE ON "expense_report"
    FOR EACH STATEMENT EXECUTE FUNCTION deny_expense_report_removal();

CREATE FUNCTION check_expense_report_claims() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    related_id TEXT;
    final_status expense_report_status;
    claim_state expense_claim_status;
    claim_count INTEGER;
BEGIN
    IF TG_TABLE_NAME = 'expense_report' THEN related_id := NEW.id;
    ELSE related_id := NEW.report_id;
    END IF;
    IF related_id IS NULL THEN RETURN NEW; END IF;
    SELECT status INTO STRICT final_status FROM "expense_report" WHERE id = related_id;
    SELECT COUNT(*) INTO claim_count FROM "expense_claim" WHERE report_id = related_id;
    IF final_status IN ('draft', 'pending', 'returned', 'rejected') AND claim_count <> 0 THEN
        RAISE EXCEPTION 'An unapproved expense report cannot have ledger claims';
    END IF;
    IF final_status IN ('payable', 'paid') AND claim_count = 0 THEN
        RAISE EXCEPTION 'An approved expense report needs ledger claims';
    END IF;
    claim_state := CASE final_status WHEN 'payable' THEN 'submitted' WHEN 'paid' THEN 'paid'
                   WHEN 'void' THEN 'void' ELSE NULL END;
    IF EXISTS (
        SELECT 1 FROM "expense_claim" c
        JOIN "expense_report" r ON r.id = c.report_id
        WHERE r.id = related_id AND (c.claimant_id <> r.claimant_id OR c.status <> claim_state)
    ) THEN
        RAISE EXCEPTION 'Expense claim state or owner does not match its report';
    END IF;
    RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER expense_report_matches_claims AFTER INSERT OR UPDATE ON "expense_report"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_expense_report_claims();
CREATE CONSTRAINT TRIGGER expense_claim_matches_report AFTER INSERT OR UPDATE ON "expense_claim"
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_expense_report_claims();
