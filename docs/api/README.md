# API

自社の基幹システムなどから NIHO finance を読み書きします。操作と項目の一覧は [openapi.json](openapi.json)（動いている API の `GET /api/v1/openapi.json` でも取れます）、設計は [27 §5](../design/27-platform.md) です。API のサーバーの作り方は [配備 §11](../ops/deploy.md#11-api)、手元で試すときは `npm run dev:api` です。

## 1. キーを作る

管理者が画面で行います。

1. 設定 › 使う機能 で「外部連携」を入にする。
2. 設定 › 連携 で「連携先を登録する」を押し、名前（例: 基幹システム）と権限を選ぶ。この後の例には、会計の設定の「読み取り」と、取引先の「読み取り」「書き込み」が要る。
3. 「キーを発行する」を押し、出た文字をコピーする。全文は 1 回しか出ない。

キーはパスワードと同じ扱いにし、サーバーの環境変数や秘密の保管場所に置きます。ブラウザやアプリの中には入れません。

```sh
export FINANCE_URL=https://api.example.com   # 手元なら http://localhost:8080
export FINANCE_KEY=nf_…
```

## 2. つながるか確かめる

```sh
curl -sS "$FINANCE_URL/api/v1/fiscal-years" -H "Authorization: Bearer $FINANCE_KEY"
```

会計期間が返れば成功です。

## 3. 取引先を 1 件入れる

`C-001` は自社のシステムでの番号です。無ければ作り、あれば直すので、こちらの ID を覚えなくて済みます。

```sh
curl -sS -X PUT "$FINANCE_URL/api/v1/partners/external/C-001" \
  -H "Authorization: Bearer $FINANCE_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: partner-C-001-v1" \
  -d '{"name":"架空商店","kind":"customer"}'
```

同じ命令をもう一度送っても 1 件のままで、同じ内容の応答が返ります（ヘッダーに `Idempotency-Replayed: true` が付く）。

`Idempotency-Key` は、書き込む要求ごとに決める 1〜200 文字です。

- 返事が来なかったとき・429・500 のときは、**同じキー**で同じ内容を送り直す。
- 内容を変えて送るときは、**新しいキー**にする。同じキーのままだと 409 `idempotency_mismatch` になる。
- 400・422 などで断られた要求のキーは残らない。直して同じキーで送れる。
- 応答を覚えておくのは 30 日。その後に同じキーで送ると、作った物の `id` だけが返る。OpenAPI から生成した型を使うときも、送り直しの応答に `id` 以外の項目があるか確かめてください。

## 4. プログラムから使う

どれも標準の機能だけで動きます。返事が無いときと 429・500 番台は、同じキーで 3 回まで送り直します。

### TypeScript（Node.js 22 以上）

```ts
import { setTimeout as sleep } from "node:timers/promises";

const { FINANCE_URL, FINANCE_KEY } = process.env;

async function put(path: string, idempotencyKey: string, body: object) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${FINANCE_URL}/api/v1${path}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${FINANCE_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    if (response?.ok) return response.json();
    const retry = !response || response.status === 429 || response.status >= 500;
    if (!retry || attempt === 3) throw new Error(response ? await response.text() : "no answer");
    await sleep(1000 * Number(response?.headers.get("Retry-After") ?? attempt));
  }
}

const partner = await put("/partners/external/C-001", "partner-C-001-v1", {
  name: "架空商店",
  kind: "customer",
});
console.log(partner.id);
```

### PHP（8.1 以上、curl 拡張）

```php
<?php
function put(string $path, string $idempotencyKey, array $body): array
{
    for ($attempt = 1; ; $attempt++) {
        $wait = $attempt;
        $curl = curl_init(getenv('FINANCE_URL') . '/api/v1' . $path);
        curl_setopt_array($curl, [
            CURLOPT_CUSTOMREQUEST => 'PUT',
            CURLOPT_HTTPHEADER => [
                'Authorization: Bearer ' . getenv('FINANCE_KEY'),
                'Content-Type: application/json',
                'Idempotency-Key: ' . $idempotencyKey,
            ],
            CURLOPT_POSTFIELDS => json_encode($body, JSON_THROW_ON_ERROR),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 30,
            CURLOPT_HEADERFUNCTION => function ($curl, string $line) use (&$wait): int {
                if (stripos($line, 'Retry-After:') === 0) {
                    $wait = (int) substr($line, 12);
                }
                return strlen($line);
            },
        ]);
        $answer = curl_exec($curl);
        $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
        if ($answer !== false && $status >= 200 && $status < 300) {
            return json_decode($answer, true, flags: JSON_THROW_ON_ERROR);
        }
        $retry = $answer === false || $status === 429 || $status >= 500;
        if (!$retry || $attempt === 3) {
            throw new RuntimeException($answer === false ? 'no answer' : $answer);
        }
        sleep($wait);
    }
}

$partner = put('/partners/external/C-001', 'partner-C-001-v1', [
    'name' => '架空商店',
    'kind' => 'customer',
]);
echo $partner['id'], PHP_EOL;
```

### Python（3.9 以上）

```python
import json, os, time
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def put(path, idempotency_key, body):
    request = Request(
        os.environ["FINANCE_URL"] + "/api/v1" + path,
        method="PUT",
        data=json.dumps(body).encode(),
        headers={
            "Authorization": "Bearer " + os.environ["FINANCE_KEY"],
            "Content-Type": "application/json",
            "Idempotency-Key": idempotency_key,
        },
    )
    for attempt in range(1, 4):
        wait = attempt
        try:
            with urlopen(request, timeout=30) as response:
                return json.load(response)
        except HTTPError as error:
            answer = error.read().decode()
            if attempt == 3 or not (error.code == 429 or error.code >= 500):
                raise RuntimeError(answer) from None
            wait = int(error.headers.get("Retry-After", attempt))
        except OSError:
            if attempt == 3:
                raise
        time.sleep(wait)


partner = put("/partners/external/C-001", "partner-C-001-v1", {"name": "架空商店", "kind": "customer"})
print(partner["id"])
```

## 5. 決まり

- 金額は円の整数、日付は `YYYY-MM-DD`、時刻は UTC。科目・税区分・セグメントは画面に出ているコードで送り、コードで返る。
- 一覧は `limit`（最大 100）と `after`。応答の `next` を次の `after` に渡し、`null` になるまで続ける。
- 知らない項目は 400 で断る。変更では、送らない項目は変わらず、`null` を送ると消える。
- 先方の番号（`externalId`）は半角の英数字と `. _ : -` で 100 文字まで。URL に載るので、氏名やメールアドレスを入れない。
- 呼び出しは連携先ごとに 1 分 120 回まで。キーを間違えた要求が続くと、その送信元を 1 分止める。
- キーを入れ替えるときは、2 本目を発行して切り替えてから、古い物を失効する。

断られたときは、次の形で返ります。`detail` はそのまま担当者に見せられる文、`code` はプログラムで見分けるための名前です。

```json
{
  "title": "Bad Request",
  "status": 400,
  "code": "invalid_request",
  "detail": "入力を確かめてください",
  "errors": [{ "field": "kind", "message": "必須の項目です" }]
}
```

| 状態 | `code` | すること |
| --- | --- | --- |
| 400 | `invalid_request` | `errors` の項目を直す |
| 401 | `invalid_key` | キーと、連携先が停止していないかを確かめる |
| 403 | `insufficient_scope`、`feature_disabled` | 設定 › 連携 の権限、設定 › 使う機能 を確かめる |
| 404 | `not_found` | 番号を確かめる。本文が無いときは URL の間違い |
| 409 | `idempotency_mismatch` | 新しい `Idempotency-Key` で送る |
| 409 | `duplicate_external_id` | 同じ番号の物がある。`existingId` がその ID |
| 409 | `period_closed`、`conflict` | 締めた期間の日付、すでにある内容を確かめる |
| 413、415 | `payload_too_large`、`unsupported_media_type` | 本文を 1 MB までの JSON にする |
| 422 | `rejected` | `detail` のとおりに直す |
| 429 | `rate_limited` | `Retry-After` の秒数を待ち、同じキーで送る |
| 500 | `internal_error` | 時間をおいて、同じキーで送る |
