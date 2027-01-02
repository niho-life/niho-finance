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
- 結果の `version` と `basis`（使った表）を、給与の記録と一緒に残しておく。あとで表の誤りが見つかったとき、計算し直す相手を選べる。

| 状態 | 意味 |
| --- | --- |
| 200 | 計算した |
| 400 | 入力の誤り。`error.errors` に項目と理由が入る |
| 401 | キーが無いか、違う |
| 413 | 本文が 1 MB を超えた |
| 422 | その期間の表が無い（`UNSUPPORTED_PERIOD`） |
| 500 | 計算の側の不具合 |
