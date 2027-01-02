-- 飲食料品 1% is a tax category of its own, beside 8%（軽減）. A database without the standard data
-- is left alone: the setup adds the same rows from the ledger package.
WITH categories (code, name, direction, sort_order) AS (
  VALUES ('sales_1r', '課税売上 1%（飲食料品）', 'sales', 25),
         ('purchase_1r', '課税仕入 1%（飲食料品）', 'purchase', 125),
         ('purchase_1r_ni', '課税仕入 1%（飲食料品・インボイスなし）', 'purchase', 145),
         ('purchase_1r_books_small', '課税仕入 1%（飲食料品）・帳簿のみ特例（少額特例）', 'purchase', 172),
         ('purchase_1r_books_vending', '課税仕入 1%（飲食料品）・帳簿のみ特例（自動販売機・自動サービス機）', 'purchase', 192)
)
INSERT INTO "tax_category" (id, code, name, direction, kind, sort_order)
  SELECT upper(substr(md5('tax_category:' || code), 1, 26)), code, name,
         direction::"tax_direction", 'taxable'::"tax_kind", sort_order
    FROM categories
   WHERE EXISTS (SELECT 1 FROM "tax_category" WHERE code = 'purchase_10')
  ON CONFLICT (code) DO NOTHING;

WITH rules (code, effective_from, effective_to, deductible_percent) AS (
  VALUES ('sales_1r', DATE '2027-04-01', NULL::date, NULL::integer),
         ('purchase_1r', DATE '2027-04-01', NULL, 100),
         ('purchase_1r_ni', DATE '2027-04-01', DATE '2028-09-30', 70),
         ('purchase_1r_ni', DATE '2028-10-01', DATE '2030-09-30', 50),
         ('purchase_1r_ni', DATE '2030-10-01', DATE '2031-09-30', 30),
         ('purchase_1r_ni', DATE '2031-10-01', NULL, 0),
         ('purchase_1r_books_small', DATE '2027-04-01', NULL, 100),
         ('purchase_1r_books_vending', DATE '2027-04-01', NULL, 100)
)
INSERT INTO "tax_rate_rule"
    (id, tax_category_code, effective_from, effective_to, rate_percent, deductible_percent)
  SELECT upper(substr(md5('tax_rate_rule:' || code || ':' || effective_from), 1, 26)),
         code, effective_from, effective_to, 1, deductible_percent
    FROM rules
   WHERE EXISTS (SELECT 1 FROM "tax_category" WHERE "tax_category".code = rules.code)
  ON CONFLICT (tax_category_code, effective_from, rate_percent) DO NOTHING;

-- The 1% rows kept disabled under the 8% codes until the law passed.
WITH removed AS (
  DELETE FROM "tax_rate_rule"
   WHERE "rate_percent" = 1
     AND "tax_category_code" IN ('sales_8r', 'purchase_8r', 'purchase_8r_ni')
  RETURNING *
)
INSERT INTO "audit_log" ("id", "actor", "action", "entity", "entity_id", "before", "reason")
  SELECT '01MB78QN00' || upper(substr(md5('tax_rate_rule.delete:' || "id"), 1, 16)),
         'system', 'tax_rate_rule.delete', 'tax_rate_rule', "id",
         jsonb_build_object(
           'taxCategoryCode', "tax_category_code",
           'effectiveFrom', "effective_from",
           'effectiveTo', "effective_to",
           'ratePercent', "rate_percent",
           'deductiblePercent', "deductible_percent",
           'enabled', "enabled",
           'note', "note"
         ),
         '飲食料品 1% を独立した税区分に変更'
    FROM removed;

ALTER TABLE "card_receipt"
  DROP CONSTRAINT "card_receipt_tax_rate_check",
  ADD CONSTRAINT "card_receipt_tax_rate_check" CHECK ("tax_rate" IN ('10', '8', '1', 'none'));
