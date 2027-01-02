# 計算の API

給与の計算を HTTP で受けるサーバー。データベースを使わず、入力も結果も保存しない。設計は [27 §7.3](../../docs/design/27-platform.md)。

## 動かす

```sh
KEY=$(openssl rand -hex 32)
export NIHO_FINANCE_CALC_KEYS="example:$(printf %s "$KEY" | shasum -a 256 | cut -d " " -f 1)"
npm -C apps/calc run build
node apps/calc/dist/server.mjs
```

`dist/server.mjs` は 1 つのファイルで、Node.js 22.12 以上だけで動く。

| 環境変数 | 内容 |
| --- | --- |
| `NIHO_FINANCE_CALC_KEYS` | 必須。`名前:キーの SHA-256` をカンマで区切る。名前は英小文字・数字・ハイフン。キーそのものは置かない。同じ名前を 2 行まで置けるので、新しいキーを足し、呼ぶ側を替えてから古い行を消す |
| `PORT` | 省くと 8080 |

## 呼ぶ

```sh
curl -sS http://localhost:8080/v1/payroll/monthly \
  -H "Authorization: Bearer $KEY" \
  --data-binary @packages/parts/parts/payroll/examples/monthly.json
```

```php
<?php
$context = stream_context_create(["http" => [
    "method" => "POST",
    "header" => "Authorization: Bearer " . getenv("CALC_API_KEY") . "\r\nContent-Type: application/json",
    "content" => json_encode($input),
    "ignore_errors" => true,
]]);
$answer = json_decode(file_get_contents("http://localhost:8080/v1/payroll/monthly", false, $context), true);
if (isset($answer["error"])) {
    throw new RuntimeException($answer["error"]["message"]);
}
foreach ($answer["result"]["deductionLines"] as $row) {
    printf("%s %s 円\n", $row["name"], number_format($row["amount"]));
}
```

- 操作と入力は [給与の部品](../../packages/parts/parts/payroll/README.md) と同じ。`GET /v1/payroll` が操作と対応している期間を、`GET /v1/payroll/<操作>` が入力の JSON Schema を返す。
- 金額は円の整数。氏名や従業員番号など、決めていない項目がある入力は断る。
- **送った入力と、受け取った答えを、そのまま給与の記録と一緒に残す。** `version` と `basis`（使った表）で、あとで表の誤りが見つかったときに計算し直す相手を選べる。入力は、版を入れ替える前に比べる見本になる。

| 状態 | 意味 |
| --- | --- |
| 200 | 計算した |
| 400 | 入力の誤り。`error.errors` に項目と理由が入る |
| 401 | キーが無いか、違う |
| 413 | 本文が 1 MB を超えた |
| 422 | その期間の表が無い（`UNSUPPORTED_PERIOD`） |
| 500 | 計算の側の不具合 |

200 のほかは、`{"error":{"code","message","errors"}}` が返る。

```json
{
  "error": {
    "code": "INVALID_INPUT",
    "message": "入力を確かめてください",
    "errors": [{ "field": "taxablePay", "code": "INVALID_TYPE", "message": "円の整数で指定してください（±9,007,199,254,740,991 まで）" }]
  }
}
```

## 組み込む

- 手当・残業・欠勤など、会社の決まりは自社のシステムで計算し、支給の額を送る。税率・料率・年齢・非課税の限度は自社のシステムに書かない。
- 控除は、列や欄を項目ごとに作らず、`deductionLines` の行を記録して、そのまま並べる。健康保険と介護保険は 1 行で返る。
- 答えを受け取れなかったとき、断られたときは、何も保存しない。1 人でも断られたら、その月の全員を保存しない。
- 確定した過去の給与は計算し直さない。切り替える前に、過去の月を API でも計算し、今までの額と並べて確かめる。

組み込む前に、会社に聞いておく。

| 聞くこと | 使う所 |
| --- | --- |
| 締め日と支払日。社会保険料を当月と翌月のどちらの給与から引くか | `paymentDate`・`wageCutoffDate`・`premiumMonth` |
| 協会けんぽの支部と、雇用保険の業種。健康保険組合なら、健康保険は計算できない | `insurance` |
| 健康保険と厚生年金で、加入や標準報酬月額が違う人がいるか | `coverage`・`standardRemuneration` |
| 家族手当の人数と、所得税の扶養親族等の数が違う人がいるか | `taxColumn` |
| 通勤の方法、運賃、片道の距離 | `commuting` |
| 賞与の支払日と、今年度に支払った賞与 | `bonus` |
| 給与の CSV を読み込んでいるほかのシステム | 控除の列の変わり方 |
