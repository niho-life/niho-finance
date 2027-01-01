# 仕訳からの帳票

仕訳から、試算表・総勘定元帳・損益の月次推移を作る。版は {{version}}。Node.js 22.12 以上で動き、ほかのパッケージを入れなくてよい。ネットワーク・ファイル・環境変数を使わない。

## JSON で使う

どの言語からでも、標準入力に JSON を渡し、標準出力の JSON を受け取る。

```sh
node cli.js trial-balance < examples/trial-balance.json
node cli.js schema trial-balance
```

{{operations}}

- 金額は円の整数。JSON の数は小数点・指数のない整数で、±9,007,199,254,740,991 の範囲で指定する。
- 知らない項目があれば断る。
- 成功は終了コード 0。入力の誤りは終了コード 1 で、`error.errors` に項目と理由が入る。操作の名前の誤りは終了コード 2。部品の不具合は終了コード 3 で `INTERNAL_ERROR` を返す。

`examples/` に、操作ごとの入力と答えがある。`npm run examples` で照らし合わせる。

## TypeScript・JavaScript で使う

```ts
import { buildTrialBalance, resolveReportPeriod } from "@niho-finance/reports";

const period = resolveReportPeriod({ fy: 1, period: "year" }, source.fiscalYears, today);
const report = buildTrialBalance(source, period!);
```

金額は `bigint` で渡す。関数の一覧は `types/parts/src/reports/index.d.ts` にある。

## 決まり

- 部門を渡さない帳簿では、部門の有無だけを確かめない。
- 科目は種類に合う表示区分を使う。科目・部門のコード、期の番号、同じ期の仕訳番号は重複させない。会計期間は重ねない。
- 反対仕訳（`kind: "reversal"`）だけに、帳簿にある取消元を `reversalOf: { fiscalYear, no }` で必ず指定する。
- 帳簿は入力の `book` で毎回渡す。科目・部門・会計期間は、コードと期の番号で指す。
- すべての仕訳を先に検証する。貸借が合わない仕訳や、会計期間の外の仕訳が 1 件でもあれば、帳票を作らずに断る。
- 決算書・消費税の集計・資金の表は、JSON の操作には無く、TypeScript の関数で使う。

## 直して使う

`source/` がすべてのソース。直したら、次の順に確かめて作り直す。

```sh
npm install
npm test
npm run build
```
