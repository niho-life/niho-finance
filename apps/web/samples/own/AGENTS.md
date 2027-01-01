# 会社専用の表と API を作る

## 1. 置き場所

リポジトリの根で `cp -R apps/web/samples/own apps/web/own` を実行する。既にある場合はそこへ追記する。自社のファイルはこのフォルダだけに置き、別の非公開リポジトリで管理する。見本を直接試す場合は `export OWN_DIR=apps/web/samples/own` を使う。

`finance.json` は `{"version":"1.0.0","contract":1}`。版は記録用。番号が合わなければ、使う本体と専用の部分を合わせる。番号だけを変えて通さない。

## 2. 表を足す

`migrations/0001_visits.sql` に次を書く。続きは `0002_名前.sql` から連番にし、流したファイルは名前も内容も変えない。

```sql
CREATE TABLE visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  partner_id text NOT NULL,
  visited_on date NOT NULL,
  memo text NOT NULL
);
CREATE INDEX visits_partner_day ON visits (partner_id, visited_on DESC, id);
```

区画は `own`。本体の取引先とは ID でつなぐ。金額は円の整数、削除は取消の記録で扱う。移行は 1 ファイルごとに確定する。取引の開始や確定は書かない。

## 3. API を足す

`server.ts` に以下を書く。経理と管理者が使える。省略時は管理者だけ。給与を扱う場合は `access: "payroll"` を指定する。

```ts
import { defineOwn, defineOwnApi } from "#finance/server";
import { z } from "zod";

const partnerId = z.string().min(1);
const register = defineOwnApi({
  method: "POST",
  path: "/visits",
  access: "accountant",
  input: z.strictObject({ partnerId, on: z.iso.date(), memo: z.string().trim().min(1).max(500) }),
  run: async ({ call, sql }, input) => {
    await call("partners.get", { id: input.partnerId });
    const [visit] = await sql<{ id: string }>`
      INSERT INTO visits (partner_id, visited_on, memo)
      VALUES (${input.partnerId}, ${input.on}, ${input.memo})
      RETURNING id
    `;
    return { id: visit!.id };
  },
});

const list = defineOwnApi({
  method: "GET",
  path: "/visits",
  access: "accountant",
  input: z.strictObject({ partnerId }),
  run: async ({ sql }, input) => ({
    items: await sql<{ id: string; on: string; memo: string }>`
      SELECT id, visited_on::text AS "on", memo FROM visits
      WHERE partner_id = ${input.partnerId}
      ORDER BY visited_on DESC, id LIMIT 100
    `,
  }),
});

export default defineOwn({ api: [register, list] });
```

`finance.user` は利用者の ID・名前・役割、`finance.today()` は日本の日付。複数の専用 SQL は `sql.transaction(async (sql) => { ... })` の中で実行する。値は必ずテンプレートの `${値}` に置く。1 文は 5 秒、要求は 15 秒まで。

本体へ書くときは `call("partners.create", { name: "架空商店", kind: "customer" }, { key: "partner-1" })` のように、登録ごとに異なるキーを使う。同じ登録をやり直すときは同じキーと入力を使う。本体の操作と専用 SQL は別々に確定する。

## 4. 確かめ方

1. 根で `npm run own:check`、`npm -C apps/web run typecheck`、`npm -C apps/web run test:unit` を実行する。テストは `server.test.ts` に `vitest` で書く。
2. 検査用 DB で `DATABASE_URL` に移行ロール、`OWN_DATABASE_URL` に同じ DB の `niho_finance_own` の接続 URL を指定する。パスワードは英数字。DB の所有者に権限の設定を依頼し、`npm run db:migrate`、`npm run own:migrate` の順で実行する。
3. `npm -C apps/web run dev` で起動し、ログインした画面から `POST /api/own/visits` に JSON で `{"partnerId":"partner-1","on":"2027-01-01","memo":"初回訪問"}` を送る。ID は検査用の取引先に置き換える。続けて `GET /api/own/visits?partnerId=partner-1` で登録を確かめる。存在しない取引先と閲覧の役割でも試す。

## 5. できないこと

読み込みは `#finance/server`、自分のフォルダ、`react`、`zod` に限る（テストは `vitest` も）。型だけの読み込みも同じ。依存の追加、リンク、`package.json`、`node_modules` は使わない。環境変数や秘密、本体の DB、ファイルの保管先に直接触れない。本体の表への外部キーも使わない。画面・追加の項目・変化の処理は後の段で扱う。
