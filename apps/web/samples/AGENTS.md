# 会社専用の部分

見本は取引先の訪問記録 `apps/web/samples/own` と従業員の研修記録・勤怠の締め履歴 `apps/web/samples/own-employees`。自社用は `apps/web/own` に置き、非公開で管理する。版と番号は `finance.json` に書く（`{"version":"1.0.0","contract":2}`）。

## 表

`defineOwn` の `tables` に書く。名前は英小文字・数字・下線。取引先とは ID でつなぐ。円は整数。表・列・索引・一意制約を足し、必須を外せる。

```ts
tables: {
  visits: {
    columns: { id: { type: "uuid", default: "uuid" }, amount: { type: "bigint", null: true }, request_key: { type: "text" } },
    key: ["id"],
    unique: [["request_key"]],
  },
},
```

## API

`server.ts` の `defineOwnApi` で方法・道・権限・入力を決める。API と表の `title` には、管理者が承認の画面で読む題を書く。権限の既定は管理者。使う物を `allow: ["partners.get", "own:write"]` のように列挙する。GET は読み取りだけ。書き込みの `call` は同じ登録に同じキーを使う。専用 SQL は別の取引で、値はテンプレートに渡す。

登録はキーを一意の列に保存し、同じキーの再送には登録済みの ID を返す。
画面では同じ登録に同じキーを使う。

```ts
    await call("partners.get", { id: input.partnerId });
    const [visit] = await sql<{ id: string }>`
      INSERT INTO visits (partner_id, visited_on, memo, request_key)
      VALUES (${input.partnerId}, ${input.on}, ${input.memo}, ${key})
      ON CONFLICT (request_key) DO UPDATE SET request_key=excluded.request_key
      RETURNING id
    `;
    return { id: visit!.id };
```

```ts
await ownApi.post("/visits", input, { key });
```

## 項目

`defineOwn` の `items.partner` に書く。キーは固定。任意で最大 30 個。`values:read:partner` と `values:write:partner` を別々に許す。値は `finance.values.get` と `set` で扱う。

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

項目とカードは対象の詳細画面があるときだけ使える。書き出したアプリでは `npm run own:check` が不足する画面を示す。

```tsx
export default defineOwnWeb({ pages: { "/visits": VisitsPage }, cards: { partner: VisitCard } });
```

## 変化の処理

`changes` の `invoice.paid` に `allow: ["invoices.get", "own:write"]` を書く。利用者は null。処理は 20 秒まで。専用 SQL は変化 ID の一意制約で重複を防ぐ。

```ts
const invoice = await call("invoices.get", { id: change.entityId });
await sql`INSERT INTO visits (partner_id, visited_on, memo, amount, request_key)
 VALUES (${invoice.partnerId},${today()},'完済後の訪問予定',${invoice.total},${change.id})
 ON CONFLICT (request_key) DO NOTHING`;
```

## 配布

Windows・Mac・Linux 共通で、① `docker compose run --rm own-build`、② `docker compose up -d`、③ 設定 › 会社専用の部分で承認の順に進める。開発では `npm run dev` が保存のたびに作り直す。

画面は枠で描く。移動は `openPage({to:"partner",id})` を使う。`to` は `partner`・`invoice`・`payable`・`entry`・`own`（`id` は専用の画面の道）で、ボタンを押した処理の中で呼ぶ。枠では location の移動・localStorage・alert・ファイルの保存は使えない。

## 確かめ方

勤怠だけなら下の手順で `OWN_DIR=apps/web/samples/own-employees` を使う。勤怠の読み取りは `attendance.employees`・`attendance.monthly`、打刻の登録は `attendance.punch` にキーを付けて呼ぶ。勤怠を締めて送信の定期処理を動かすと、`attendance.closed` が変化 ID ごとに締め月を 1 行記録する。ナビの「勤怠の締め履歴」から `/own/closings` を開き、設定の「会社専用の部分」で処理結果を確かめる。

1. 見本なら根で `export OWN_DIR=apps/web/samples/own`。 `npm run own:check`、`npm -C apps/web run typecheck`、`npm -C apps/web run test:unit` を実行する。
2. 検査用 DB に移行ロールの `DATABASE_URL` と専用の `OWN_DATABASE_URL` を設定し、`npm run db:migrate`、`npm run own:migrate` の順に実行する。
3. `npm -C apps/web run dev` で訪問を登録し、取引先の項目とカード、完済後の予定、設定の処理結果を確かめる。

## できないこと

依存・本体の列・本体への外部キー・必須項目の追加、秘密や本体 DB の直接利用は禁止。読み込みは自社フォルダ、`react`、`zod`、`#finance/server`、`#finance/web` に限る。テストは `vitest` も使える。画面からサーバー用の入口を読まない。給与を扱う場合は表を使う API と全画面・カードに `access: "payroll"` を書く。
