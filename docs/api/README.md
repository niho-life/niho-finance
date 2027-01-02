# API

自社の基幹システムなどから NIHO Office を読み書きします。操作と項目の一覧は [openapi.json](openapi.json)（動いている API の `GET /api/v1/openapi.json` でも取れます）、設計は [27 §5](../design/27-platform.md) です。API のサーバーの作り方は [配備 §11](../ops/deploy.md#11-api)、手元で試すときは `npm run dev:api` です。

## 1. キーを作る

管理者が画面で行います。

1. 設定 › 使う機能 で「外部連携」を入にする。
2. 設定 › 外部連携 で「連携先を登録する」を押し、名前（例: 基幹システム）と権限を選ぶ。この後の例には、会計の設定の「読み取り」と、取引先の「読み取り」「書き込み」が要る。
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
function put(string $path, string $idempotencyKey, array $body, string $method = "PUT"): array
{
    for ($attempt = 1; ; $attempt++) {
        $wait = $attempt;
        $curl = curl_init(getenv('FINANCE_URL') . '/api/v1' . $path);
        curl_setopt_array($curl, [
            CURLOPT_CUSTOMREQUEST => $method,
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

## 組み込みの例

次の Python の例は、先に登録した取引先の `partner["id"]` と、`GET /wallets` で確認した入金先の ID を使います。書き込みを送り直すときは同じキーを使います。

```python
import csv
import json
import os
from urllib.request import Request, urlopen


def call(path, body=None, once=None):
    headers = {"Authorization": "Bearer " + os.environ["FINANCE_KEY"]}
    if body is not None:
        headers.update({"Content-Type": "application/json", "Idempotency-Key": once})
    request = Request(
        os.environ["FINANCE_URL"] + "/api/v1" + path,
        headers=headers,
        data=None if body is None else json.dumps(body).encode(),
    )
    with urlopen(request, timeout=30) as response:
        return json.load(response)
```

### 基幹システムの売上から請求書を発行する

`invoices:write` と `invoices:read` を使います。下書きの数量と単価は文字列で送り、入金を確認してから入金額を記録します。発行後の `pdf` は保管が済むと `ready` になります。

```python
draft = call("/invoices", {
    "docType": "invoice", "externalId": "SALE-17", "partnerId": partner["id"],
    "issueDate": "2027-01-10", "pricesIncludeTax": True,
    "lines": [{"name": "作業", "quantity": "1.5", "unitPrice": "2000", "taxCategoryCode": "sales_10"}],
}, "sale-17-draft")
path = "/invoices/" + draft["id"]
call(path + "/issue", {}, "sale-17-issue")
call(path + "/payments", {
    "walletId": os.environ["FINANCE_WALLET_ID"], "paidOn": "2027-01-20", "amount": 3000,
}, "sale-17-payment")
print(call(path)["pdf"])
```

領収書の下書きには `docType: "receipt"` と、取引日 `transactionDate`、入金日 `receivedOn`、税区分別の税込金額 `amounts` を使います。各金額は `taxCategoryCode` と `amount` で指定します。

請求書・領収書の詳細で `pdfDocumentId` が返ったら、`documents:read` で `GET /documents/{id}/file` を呼び、`content` を base64 から戻すと控えの PDF を取得できます。

### 給与ソフトの結果を仕訳で登録する

`entries:write` で通常の仕訳を登録します。給与ソフトで集計した例です。科目のコードは会社の設定に合わせます。

```python
call("/entries/journal", {
    "externalId": "PAY-2027-01", "entryDate": "2027-01-25", "description": "1月分の給与",
    "lines": [
        {"side": "debit", "accountCode": "5210", "taxCategoryCode": "na", "amount": 250000},
        {"side": "credit", "accountCode": "2100", "taxCategoryCode": "na", "amount": 250000},
    ],
}, "pay-2027-01")
```

### 機器から打刻を送る

`attendance:read` で従業員の ID を確認し、`attendance:write` で送ります。時刻は UTC です。機器の記録番号は打刻ごとに変えます。

```python
employee = call("/employees?status=active")["items"][0]
call("/attendance/punches", {
    "employeeId": employee["id"], "kind": "clock_in",
    "punchedAt": "2027-01-05T00:00:00Z", "externalId": "CLOCK-501",
}, "punch-501")
```

### 請求書を預けて支払予定を登録する

`documents:write` と `payables:write` を使います。ファイルは 10 MB、本文は 14 MB までです。同じファイルがあればその証憑の ID が返ります。

```python
import base64

with open("invoice.pdf", "rb") as f:
    document = call("/documents", {
        "fileName": "invoice.pdf", "mime": "application/pdf", "kind": "invoice_in",
        "content": base64.b64encode(f.read()).decode(), "externalId": "DOC-35",
    }, "document-35")
call("/payables", {
    "documentId": document["id"], "partnerId": partner["id"], "externalId": "BILL-35",
    "invoiceDate": "2027-01-05", "amount": 11000,
    "accountCode": "5330", "taxCategoryCode": "purchase_10",
}, "bill-35")
```

### 自社サイトの問い合わせを受け付ける

フォームを受け取るサーバーのプログラムから、`customers:write` のキーで `POST /customers/intake` を送ります。1 回で、顧客・対応の記録・次の予定（`task`、任意）が残ります。同じ電話かメールと名前の顧客がいれば、新しく作らずに、空いている項目と記録を足します。

```php
// 上の put を使う。フォームの画面を作るときに、送信の番号を隠し項目に入れておく:
// <input type="hidden" name="submission" value="<?= bin2hex(random_bytes(16)) ?>">
$result = put('/customers/intake', $_POST['submission'], [
    'kind' => 'person',
    'name' => $_POST['name'],
    'email' => $_POST['email'],
    'source' => '自社サイト',
    'record' => ['kind' => 'message', 'content' => $_POST['message']],
], 'POST');
```

送信の番号が同じなら、二重に押されても 1 件しか残りません。キーは公開しないでください。ブラウザの JavaScript からは呼べません。

### 基幹システムの顧客と案件をそろえる

`customers:write` で `PUT /customers/external/{externalId}` に区分と名前を、`PUT /customers/deals/external/{externalId}` に顧客の番号（`customerExternalId`）と件名（`title`）を送ります。登録済みなら送った項目だけを更新します。

`customers:read` で変化を受け、ID で最新の情報を読みます。`customer.merged` では関連 ID の顧客に付け替え、`customer.erased` では顧客と記録・予定・案件の控えを消します。

### 案件の受注を登録し、収支と工数を読む

`deals:read` `deals:write` と `hours:read` を使います。金額は会社の消費税の扱いに合わせ、税抜（免税の会社は税込）の円で送ります。返る原価に人件費は含みません。人件費が要るときは、工数の時間に自社の単価を掛けます。

```python
deal = call("/deals?status=active")["items"][0]
call("/deals/" + deal["id"] + "/orders", {
    "orderedOn": "2027-01-12", "title": "追加の作業", "amount": 120000, "taxAmount": 12000,
}, "order-88")
result = call("/deals/" + deal["id"])
print(result["order"], result["sales"], result["cost"], result["workedMinutes"])
hours = call("/hours?from=2027-01-01&to=2027-01-31")["items"]
```

ほかのシステムで付けた工数は、`hours:write` で `PUT /hours/days` に 1 人の 1 日分をまとめて送ります。その日の記録は、送った内容に入れ替わります。確定した月は変えられません。

### 成果報酬の成果を送る

`deals:write` で、`from` 以後に確定した成果の全部を毎回送ります。1 回に 1,000 件までです。先方の番号は案件内で一意にし、目印には種類と番号だけを書きます。氏名などの個人情報は入れないでください。金額は税抜の円です。

前回までの成果のうち、期間内で今回の一覧から消えたものは取り消されます。全件を取り消すときは `results: []` を送ります。内容を変えた送信には新しいキーを使い、通信失敗時の再送には同じキーを使います。

```sh
curl -sS -X PUT "$FINANCE_URL/api/v1/deals/$DEAL_ID/fee-results" \
  -H "Authorization: Bearer $FINANCE_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: fee-example-001' \
  -d '{"from":"2027-01-01","results":[{"externalId":"case-1024","occurredOn":"2027-01-20","label":"購入 No.1024","baseAmount":1560000}]}'
```

上の PHP の `put` を使う例です。

```php
$result = put('/deals/' . rawurlencode(getenv('DEAL_ID')) . '/fee-results', 'fee-example-001', [
    'from' => '2027-01-01',
    'results' => [[
        'externalId' => 'case-1024',
        'occurredOn' => '2027-01-20',
        'label' => '購入 No.1024',
        'baseAmount' => 1560000,
    ]],
]);
echo $result['added'], PHP_EOL;
```

応答の `added`、`updated`、`cancelled`、`restored`、`outOfRange`、`unchanged` は追加・変更・取消・取消の撤回・設定期間外・変更なしの件数です。自動で下書きを作ると `invoiceId` にその ID が入り、作らなければ `null` です。

### 試算表を表計算に取り込む

`reports:read` だけで給与に関わる科目の合計も画面と同じ額で読めます。内訳と摘要は出ません。

`reports:read` で第 1 期を読み、CSV に保存します。期首と期末は科目の通常の貸借方向を正とします。セグメントを指定すると損益の科目に反映されます。

```python
report = call("/reports/trial-balance?fiscalYearNo=1")
with open("trial-balance.csv", "w", encoding="utf-8-sig", newline="") as file:
    writer = csv.writer(file)
    writer.writerow(["科目コード", "科目名", "期首", "借方", "貸方", "期末"])
    for row in report["accounts"]:
        writer.writerow([row[key] for key in ("accountCode", "name", "opening", "debit", "credit", "closing")])
```

## 5. 変わった物だけを取りに来る

取引先・取引・請求書の登録や取消、入金があったときに、その種類と ID だけを順に受け取れます。毎回の全件の読み直しが要りません。

1. はじめに `GET /api/v1/changes/latest` の `next` を控えてから、一覧の API で全件を読む。
2. 定期的に `GET /api/v1/changes?after=<控えた値>` を呼び、`data` の `entity` と `entityId` で今の内容を読み直す。
3. 処理が終わったら `next` を控え直す。`hasMore` が `true` の間は続けて呼ぶ。`data` が空でも `next` は控える。

```sh
curl -sS "$FINANCE_URL/api/v1/changes?after=$NEXT" -H "Authorization: Bearer $FINANCE_KEY"
```

- 出るのは、そのキーの「読み取り」の権限で読める物だけ。給与から作られた取引には、給与の「読み取り」も要る。
- 残るのは 30 日分で、外部連携を使い始めた後の変化だけ。それより前から続けようとすると 410 `cursor_expired` になるので、1 からやり直す。
- 名前（`name`）の一覧は [27 §6](../design/27-platform.md#6-変化の知らせ) にある。知らない名前は読み飛ばす。

### 5.1 通知を受け取る

管理者が設定 › 外部連携 › 連携先で HTTPS の送信先を登録します。登録後の変化を 5 分ごとに POST します。通知対象を選ばなければ、読み取り権限のある全種類が対象です。

```json
{"type":"partner.created","timestamp":"2027-01-01T00:00:00.000Z","data":{"entity":"partner","id":"partner_1","externalId":null,"relatedId":null}}
```

- `type` は §5 の変化名です。試験送信は `test` です。本文の `timestamp` は発生時刻です。
- `webhook-id` は変化の ID です。再送でも同じです。署名を確認してからこの ID で重複を除き、対象の現在の値を読み直してください。順番が前後することがあります。
- 登録時の署名鍵 `whsec_…` を安全に保管します。更新後 24 時間は `webhook-signature` に新旧の署名が空白区切りで並びます。手元の鍵で一つでも一致すれば受け付けます。
- 受理したら 10 秒以内に 2xx を返します。失敗時は最大 8 回試行します。410 は送信先の停止です。
- 休止が 30 日を超えると、配信の準備ができる前に保存期限を過ぎた変化は送られないので、受け取る側は全件を読み直してください。
- 以下の例は `id`、`ts`、`signatures` に順に `webhook-id`、`webhook-timestamp`（送信時刻の Unix 秒）、`webhook-signature` を渡します。JSON を解析する前の本文のバイト列を `raw`、署名鍵を `key` に渡します。時刻の許容差は 5 分です。

```ts
import { createHmac, timingSafeEqual } from "node:crypto";
function verify(id: string, ts: string, signatures: string, raw: Buffer, key: string) {
  if (!/^\d+$/.test(ts) || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  if (!key.startsWith("whsec_")) return false;
  const secret = Buffer.from(key.slice(6), "base64");
  if (secret.length !== 32 || secret.toString("base64") !== key.slice(6)) return false;
  const mac = createHmac("sha256", secret);
  const expected = Buffer.from("v1," + mac.update(id + "." + ts + ".").update(raw).digest("base64"));
  return signatures.split(" ").some(s => {
    const actual = Buffer.from(s);
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}
```

```php
function verify($id, $ts, $signatures, $raw, $key) {
    if (!ctype_digit($ts) || abs(time() - (int)$ts) > 300) return false;
    if (!str_starts_with($key, "whsec_")) return false;
    $secret = base64_decode(substr($key, 6), true);
    if ($secret === false || strlen($secret) !== 32 || base64_encode($secret) !== substr($key, 6)) return false;
    $mac = hash_hmac("sha256", "$id.$ts." . $raw, $secret, true);
    $expected = "v1," . base64_encode($mac);
    foreach (explode(" ", $signatures) as $s) {
        if (hash_equals($expected, $s)) return true;
    }
    return false;
}
```

```python
import base64, hmac, time

def verify(id, ts, signatures, raw, key):
    if len(ts) > 20 or not ts.isascii() or not ts.isdigit() or abs(time.time() - int(ts)) > 300:
        return False
    if not key.startswith("whsec_"): return False
    try:
        secret = base64.b64decode(key[6:], validate=True)
    except ValueError:
        return False
    if len(secret) != 32 or base64.b64encode(secret).decode() != key[6:]:
        return False
    mac = hmac.digest(secret, f"{id}.{ts}.".encode() + raw, "sha256")
    expected = b"v1," + base64.b64encode(mac)
    return any(hmac.compare_digest(expected, s.encode()) for s in signatures.split(" "))
```

## 6. 決まり

- 本文は証憑の登録を除き 1 MB までです。
- 金額は円の整数、日付は `YYYY-MM-DD`、時刻は UTC。科目・税区分・セグメントは画面に出ているコードで送り、コードで返る。
- 一覧は `limit`（最大 100）と `after`。応答の `next` を次の `after` に渡し、`null` になるまで続ける（変化の一覧だけは §5 のとおり）。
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
| 403 | `insufficient_scope`、`feature_disabled` | 設定 › 外部連携 の権限、設定 › 使う機能 を確かめる |
| 404 | `not_found` | 番号を確かめる。本文が無いときは URL の間違い |
| 409 | `idempotency_mismatch` | 新しい `Idempotency-Key` で送る |
| 409 | `duplicate_external_id` | 同じ番号の物がある。`existingId` がその ID |
| 409 | `period_closed`、`conflict` | 締めた期間の日付、すでにある内容を確かめる |
| 410 | `cursor_expired` | §5 の 1 からやり直す |
| 413、415 | `payload_too_large`、`unsupported_media_type` | 本文を 1 MB までの JSON にする（証憑の登録は 14 MB まで） |
| 422 | `rejected` | `detail` のとおりに直す |
| 429 | `rate_limited` | `Retry-After` の秒数を待ち、同じキーで送る |
| 500 | `internal_error` | 時間をおいて、同じキーで送る |

## 従業員名簿

`GET /employees` は `attendance:read` または `employees:read` で使えます。`externalId` と `updatedFrom`（UTC）で絞れます。個別の `GET /employees/{id}` とログインのメールの返却には `employees:read` が必要です。

`employees:write` で従業員のログインを作れます。書き込みには取引先と同じく Idempotency-Key を付けます。`POST /employees` と `PUT /employees/external/{externalId}` の新規登録には `name`、`kind`（employee または officer）、`hiredOn` が必要です。登録済みの番号への PUT と `PATCH /employees/{id}` は送った項目だけを変更します。退職は `leftOn` に日付、取り消しは null を送ります。`email` を送ると、ログインの無い従業員にログインを作ります。登録済みと同じメールを送り直しても構いません。変更・取り外しは画面で行います。
