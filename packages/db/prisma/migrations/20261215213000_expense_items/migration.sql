CREATE TABLE "expense_item" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "account_id" TEXT NOT NULL REFERENCES "account"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "tax_category_code" TEXT NOT NULL REFERENCES "tax_category"("code") ON DELETE RESTRICT ON UPDATE CASCADE,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "transport_default" BOOLEAN NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX "expense_item_name_key" ON "expense_item"("name");
CREATE UNIQUE INDEX "expense_item_transport_default_key" ON "expense_item"("transport_default") WHERE "transport_default";
ALTER TABLE "expense_item" ADD CHECK ("is_active" OR NOT "transport_default");

WITH created AS (
INSERT INTO "expense_item" ("id", "name", "account_id", "tax_category_code", "sort_order", "transport_default")
SELECT 'standard-expense-' || sample.pos, sample.name, account.id, tax.code, sample.pos * 10,
       sample.pos = 1 AND account.is_active AND tax.is_active
FROM (VALUES
    (1,'電車・バス','5360'), (2,'タクシー','5360'), (3,'宿泊','5360'),
    (4,'会議の飲食','5370'), (5,'書籍・資料','5420'), (6,'文房具・消耗品','5330'),
    (7,'郵送・通信','5320'), (8,'ソフトウェア','5325'), (9,'修繕','5340'), (10,'広告','5350')
) AS sample(pos, name, code)
JOIN "account" account ON account.code = sample.code
JOIN "tax_category" tax ON tax.code = 'purchase_10'
ON CONFLICT DO NOTHING
RETURNING "id"
)
INSERT INTO "audit_log" ("id", "actor", "action", "entity", "after", "reason")
SELECT '01M9W21300' || upper(substr(md5(string_agg("id", ',' ORDER BY "id")), 1, 16)),
       'system', 'expense_item.bootstrap', 'expense_item',
       jsonb_build_object('count', count(*)), '既定の経費の種類を登録'
FROM created
HAVING count(*) > 0;
