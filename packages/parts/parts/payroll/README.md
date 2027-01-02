# 給与の計算

月の給与・賞与・会社全体の社会保険料・年末調整を計算する。税額表・保険料額表・料率を中に持つ。版は {{version}}。Node.js 22.12 以上で動き、ほかのパッケージを入れなくてよい。ネットワーク・ファイル・環境変数を使わない。

## JSON で使う

どの言語からでも、標準入力に JSON を渡し、標準出力の JSON を受け取る。

```sh
node cli.js monthly < examples/monthly.json
node cli.js schema monthly
```

{{operations}}

- 金額は円の整数。JSON の数は小数点・指数のない整数で、±9,007,199,254,740,991 の範囲で指定する。
- 知らない項目があれば断る。
- 成功は終了コード 0。入力の誤りは終了コード 1 で、`error.errors` に項目と理由が入る。操作の名前の誤りは終了コード 2。部品の不具合は終了コード 3 で `INTERNAL_ERROR` を返す。

`examples/` に、操作ごとの入力と答えがある。`npm run examples` で照らし合わせる。

## TypeScript・JavaScript で使う

```ts
import { calculatePayroll, type CalendarDate, type YearMonth } from "@niho-finance/payroll";

const pay = calculatePayroll(
  {
    paymentDate: "2026-07-25" as CalendarDate,
    premiumMonth: "2026-06" as YearMonth,
    worker: "employee",
    taxablePay: 300_000n,
    nonTaxablePay: 12_000n,
    standardRemuneration: { health: 320_000n, pension: 320_000n },
    coverage: { health: true, care: false, pension: true, employment: true },
    taxColumn: { column: "kou", dependents: 1 },
    residentTax: 14_200n,
  },
  { kenpoPrefecture: "14", employmentInsuranceBusiness: "general" },
);
```

金額は `bigint` で渡す。関数の一覧は `types/parts/src/payroll/index.d.ts` にある。

## 結果の項目

`result` の主な項目。ほかの項目と形は `examples/*.expected.json` にある。

| 項目 | 内容 |
| --- | --- |
| `grossPay`（賞与は `bonus`） | 支給の合計 |
| `deductionLines` | 明細に並べる控除の行 |
| `totalDeductions` | 控除の合計 |
| `netPay` | 差引支給額 |
| `withholdingBase` | 源泉所得税の対象の額。次の賞与の `previousMonth.pay` に使う |
| `coverage` | 計算に使った保険の対象 |
| `standardBonus`（賞与） | 標準賞与額。`health` を年度の合計に足す |

誤りは `{"error":{"code","message","errors":[{"field","code","message"}]}}`。`field` は入力の項目の場所（例: `standardRemuneration.health`）で、項目に結び付かない誤りでは入らない。

## 対応している期間

{{periods}}

表に無い日付は `UNSUPPORTED_PERIOD` で断る。結果の `basis` に、使った表と期間が入る。

## 版を入れ替える

新しい版のフォルダで、自社の見本を前の版と比べる。

```sh
node compare.js ../payroll-1.0.0 ../samples
```

見本は `samples/<操作>/` に置く入力の JSON（例: `samples/monthly/employee-2026-12.json`）。氏名は入れない。終了コード 0 なら、今までの結果が同じなので、そのまま入れ替えてよい。1 なら違う所を表示するので、人が確かめる。見本が無いときと呼び方の誤りは 2。

新しい年の表が入ったことも確かめるなら、その年の日付の見本を足しておく。

## 決まり

- `monthly` と `bonus` の `deductionLines` は、明細に並べる控除の行。`name` と `amount` をそのまま並べる。合計は `totalDeductions` と同じ。種類が増えることがあるので、行の数を決め打ちしない。0 円の行もある。
- **年齢で決まる保険は、`birthDate`（生年月日）を渡して任せる。** `coverage` には、年齢を考えずに、加入しているかを入れる。`care` は省く。40 歳と 65 歳の介護保険、70 歳の厚生年金、75 歳の健康保険を、誕生日の前日に達する決まりで判定する。使った対象は結果の `coverage` に入る。`birthDate` を渡さないときは、`care` まで自分で決めて渡す。
- **通勤手当は、`commuting` に額と通勤の方法を渡して任せる。** 非課税の限度を支払日の表で決めて、超えた分を課税にする。このとき `taxablePay` と `nonTaxablePay` に通勤手当を入れない。`km` は片道の距離で、1 km 未満を切り捨てる。
- 保険に入っていない人の `standardRemuneration` は 0 にする。
- 社宅の費用など、税の後で引く額を `postTaxDeductions` に入れると、「その他の控除」の行になり、`totalDeductions` と `netPay` に反映される。自社で引くなら入れない。両方で引かない。
- `bonus` の保険料率と年齢は、支払日の月で決める。
- `bonus` の `previousMonth` は、前の月に支払った給与。`monthly` の結果の `withholdingBase` を `pay` に、`incomeTax` を `incomeTax` に入れる。前の月に給与を支払っていなければ `null`。
- `bonus` の `priorHealthStandardBonus` は、同じ年度（4 月〜翌年 3 月）に支払った前回までの賞与の、結果の `standardBonus.health` の合計。社会保険料を免除した賞与も足す。初回は 0。
- 同じ月に 2 回以上賞与を払うときは合わせて 1 回で計算する。
- `year-end` で対象外（`eligible: false`）なら `settlement` は `null`。
- 標準報酬月額は、決まった額を入力する。計算するときは `determineStandardRemuneration` を使う。
- 会社負担の社会保険料は 1 人ずつ求めない。納入告知額は全員分を足してから切り捨てるので、`office-insurance` で会社全体を計算する。
- 健康保険は協会けんぽの料率だけを持つ。健康保険組合の料率は入っていない。

## 直して使う

`source/` がすべてのソース。直したら、次の順に確かめて作り直す。

```sh
npm install
npm test
npm run build
```
