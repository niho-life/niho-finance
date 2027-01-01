# 帳簿・消費税・償却の計算

仕訳の検証、消費税、請求書の税額、固定資産の償却予定を計算する。版は {{version}}。Node.js 22.12 以上で動き、ほかのパッケージを入れなくてよい。ネットワーク・ファイル・環境変数を使わない。

## JSON で使う

どの言語からでも、標準入力に JSON を渡し、標準出力の JSON を受け取る。

```sh
node cli.js invoice-totals < examples/invoice-totals.json
node cli.js schema invoice-totals
```

{{operations}}

- 金額は円の整数。JSON の数は小数点・指数のない整数で、±9,007,199,254,740,991 の範囲で指定する。
- 知らない項目があれば断る。
- 成功は終了コード 0。入力の誤りは終了コード 1 で、`error.errors` に項目と理由が入る。操作の名前の誤りは終了コード 2。部品の不具合は終了コード 3 で `INTERNAL_ERROR` を返す。

`examples/` に、操作ごとの入力と答えがある。`npm run examples` で照らし合わせる。

## TypeScript・JavaScript で使う

```ts
import { inclusiveTaxAmount } from "@niho-finance/ledger";

inclusiveTaxAmount(11_000n, 10); // 1000n
```

金額は `bigint` で渡す。関数の一覧は `types/parts/src/ledger/index.d.ts` にある。

## 対応している期間

{{periods}}

表に無い日付は `UNSUPPORTED_PERIOD` で断る。結果の `basis` に、使った表と期間が入る。

## 決まり

- `consumption-tax` は帳簿のみ特例を受けない。控除には金額・日付・事業者の条件の確認が要る。
- 数量と単価は半角で、小数点は `.`、桁区切りは 3 桁ごとの `,` を使う。
- `depreciation-plan` は標準の科目表で償却できる科目を使う。除却日は取得日以降にし、期は古い順に続ける。計上額は 0 円から期首簿価が下限に達する額まで。定額法・定率法は 1 円、一括・即時償却は 0 円を残す。
- 請求書の消費税は、税率ごとに 1 回だけ端数を処理する。行ごとには処理しない。
- `validate-entry` は、正しくない仕訳にも終了コード 0 で `valid: false` と理由を返す。

## 直して使う

`source/` がすべてのソース。直したら、次の順に確かめて作り直す。

```sh
npm install
npm test
npm run build
```
