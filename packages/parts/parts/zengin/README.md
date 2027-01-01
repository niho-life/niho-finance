# 全銀形式のファイル

総合振込・給与振込・賞与振込のファイルを作り、入出金取引明細のファイルを読む。版は {{version}}。Node.js 22.12 以上で動き、ほかのパッケージを入れなくてよい。ネットワーク・ファイル・環境変数を使わない。

## JSON で使う

どの言語からでも、標準入力に JSON を渡し、標準出力の JSON を受け取る。

```sh
node cli.js write-transfer < examples/write-transfer.json
node cli.js schema write-transfer
```

{{operations}}

- 金額は円の整数。JSON の数は小数点・指数のない整数で、±9,007,199,254,740,991 の範囲で指定する。
- 知らない項目があれば断る。
- 成功は終了コード 0。入力の誤りは終了コード 1 で、`error.errors` に項目と理由が入る。操作の名前の誤りは終了コード 2。部品の不具合は終了コード 3 で `INTERNAL_ERROR` を返す。

`examples/` に、操作ごとの入力と答えがある。`npm run examples` で照らし合わせる。

## TypeScript・JavaScript で使う

```ts
import { writeZenginTransfer } from "@niho-finance/zengin";

const file = writeZenginTransfer({ kind: "general", transferDate, sender, transfers });
```

金額は `bigint` で渡す。関数の一覧は `types/parts/src/zengin/index.d.ts` にある。

## 決まり

- ファイルの文字コードは Shift_JIS なので、JSON では中身を Base64 で受け渡す。
- 口座名義は全銀の文字（半角カナ・英大文字・数字・一部の記号）だけを受ける。使えない文字は断る。
- ファイルを作るだけで、銀行へは送らない。

## 直して使う

`source/` がすべてのソース。直したら、次の順に確かめて作り直す。

```sh
npm install
npm test
npm run build
```
