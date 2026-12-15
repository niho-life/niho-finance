WITH reasons (key, label, position) AS (
  VALUES ('small', '少額特例', 0),
         ('public_transport', '公共交通機関', 1),
         ('vending', '自動販売機・自動サービス機', 2),
         ('mailbox', '郵便切手類のポスト投函', 3),
         ('business_travel', '出張旅費・宿泊費・日当', 4),
         ('commuting', '通勤手当', 5),
         ('used_goods', '古物・質物などの買取り', 6)
), rates (suffix, label, position, percent) AS (
  VALUES ('10', '10%', 0, 10), ('8r', '8%（軽減）', 1, 8)
), categories AS (
  SELECT 'purchase_' || rates.suffix || '_books_' || reasons.key AS code,
         '課税仕入 ' || rates.label || '・帳簿のみ特例（' || reasons.label || '）' AS name,
         170 + reasons.position * 10 + rates.position AS sort_order, rates.percent
    FROM reasons CROSS JOIN rates
   WHERE EXISTS (SELECT 1 FROM "tax_category" WHERE code = 'purchase_10')
), seeded AS (
  INSERT INTO "tax_category" (id, code, name, direction, kind, sort_order)
    SELECT upper(substr(md5('tax_category:' || code), 1, 26)), code, name,
           'purchase'::"tax_direction", 'taxable'::"tax_kind", sort_order
      FROM categories
    ON CONFLICT (code) DO NOTHING
)
INSERT INTO "tax_rate_rule" (id, tax_category_code, effective_from, rate_percent, deductible_percent)
  SELECT upper(substr(md5('tax_rate_rule:' || code), 1, 26)), code, DATE '2023-10-01', percent, 100
    FROM categories
  ON CONFLICT (tax_category_code, effective_from, rate_percent) DO NOTHING;
