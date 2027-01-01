# 会社専用の部分

見本は `apps/web/samples/own`。自社用は `apps/web/own` に置き、非公開で管理する。版と番号は `finance.json` に書く。

## 表

`migrations/0001_visits.sql` から連番で書く。適用済みの名前と内容は固定。取引先とは ID でつなぐ。円は整数。

```sql
ALTER TABLE visits ADD COLUMN change_id text UNIQUE,
 ADD COLUMN request_key text UNIQUE,
 ADD COLUMN amount bigint;
```

## API

`server.ts` の `defineOwnApi` で方法・道・権限・入力を決める。権限の既定は管理者。書き込みの `call` は同じ登録に同じキーを使う。専用 SQL は別の取引で、値はテンプレートに渡す。

```ts
    await call("partners.get", { id: input.partnerId });
    const [visit] = await sql<{ id: string }>`
      INSERT INTO visits (partner_id, visited_on, memo, request_key)
      VALUES (${input.partnerId}, ${input.on}, ${input.memo}, ${key ?? null})
      ON CONFLICT (request_key) DO UPDATE SET request_key=excluded.request_key
      RETURNING id
    `;
    return { id: visit!.id };
```

## 項目

`defineOwn` の `items.partner` に書く。キーは固定。任意で最大 30 個。値は `finance.values.get` と `set` で扱う。

```ts
items: {
  partner: [
    { key: "area", label: "担当地域", type: "select", options: ["東", "西"] },
    { key: "visitedOn", label: "前回の訪問日", type: "date" },
  ],
},
```

## 画面

`server.ts` の `pages` と `cards` に題名と権限を書く。対応する部品を `web.tsx` に置く。

```tsx
export default defineOwnWeb({ pages: { "/visits": VisitsPage }, cards: { partner: VisitCard } });
```

## 変化の処理

`changes` の `invoice.paid` に `allow: ["invoices.get"]` を書く。利用者は null。処理は 20 秒まで。専用 SQL は変化 ID の一意制約で重複を防ぐ。

```ts
const invoice = await call("invoices.get", { id: change.entityId });
await sql`INSERT INTO visits (partner_id, visited_on, memo, amount, change_id)
 VALUES (${invoice.partnerId},${today()},'完済後の訪問予定',${invoice.total},${change.id})
 ON CONFLICT (change_id) DO NOTHING`;
```

## 確かめ方

1. 見本なら根で `export OWN_DIR=apps/web/samples/own`。 `npm run own:check`、`npm -C apps/web run typecheck`、`npm -C apps/web run test:unit` を実行する。
2. 検査用 DB に移行ロールの `DATABASE_URL` と専用の `OWN_DATABASE_URL` を設定し、`npm run db:migrate`、`npm run own:migrate` の順に実行する。
3. `npm -C apps/web run dev` で訪問を登録し、取引先の項目とカード、完済後の予定、設定の処理結果を確かめる。

## できないこと

依存・本体の列・外部キー・必須項目の追加、秘密や本体 DB の直接利用は禁止。読み込みは自社フォルダ、`react`、`zod`、`#finance/server`、`#finance/web` に限る。テストは `vitest` も使える。画面からサーバー用の入口を読まない。
