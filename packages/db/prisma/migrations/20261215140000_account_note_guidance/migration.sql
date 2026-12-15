-- Rewrite only the old shipped wording and audit every affected row atomically.
-- The fixed ULID timestamp is this migration's timestamp; the hash suffix is stable per account.
WITH replacements (code, old_note, new_note) AS (
    VALUES
        ('5100', '法人への外注。個人の業務委託は 5110', '法人への外注。個人への委託は業務委託費'),
        ('5300', '居住用は非課税（purchase_exempt）', '居住用の家賃は非課税'),
        ('5325', '海外 SaaS でインボイスなしなら purchase_10_ni', '海外 SaaS は取引内容やインボイスの有無に応じて税区分を確認'),
        ('5370', '飲食は軽減税率の可能性（purchase_8r）', '持ち帰りの飲食料品には軽減税率（8%）が適用されることがある')
), changed AS (
    UPDATE "account" AS a
    SET "note" = r.new_note, "updated_at" = CURRENT_TIMESTAMP
    FROM replacements AS r
    WHERE a."code" = r.code AND a."note" = r.old_note
    RETURNING a."id", r.code, r.old_note, r.new_note
)
INSERT INTO "audit_log" ("id", "actor", "action", "entity", "entity_id", "before", "after", "reason")
SELECT '01M9W14R40' || upper(substr(md5("id" || code || new_note), 1, 16)),
       'system', 'account.update', 'account', "id",
       jsonb_build_object('note', old_note), jsonb_build_object('note', new_note),
       '既定の科目の説明を更新'
FROM changed;
