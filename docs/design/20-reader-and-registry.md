# 20. 証憑の読み取りと登録番号の照合（v2 E の仕様）

Issue #18 の仕様。撮った領収書・受け取った請求書から 日付・合計・税率別の内訳・発行者・登録番号・但し書き を読み取って提案し、取引先の登録番号を国税庁の公表システム Web-API で照合する。前提は [04 §4・§5](04-integrations.md)、[03 §2.2・§2.4](03-compliance.md)、[05 §2.4](05-ui-ux.md)、[13 証憑](13-documents.md)（保存層・詳細・受信箱）、`packages/ledger/src/identifiers.ts`（登録番号と法人番号の検査）。

## 1. 方針と不変条件

- 読み取りは**提案だけ**。読み取りが書くのは `Document.extraction`（提案と検証の結果）と件数の記録だけで、証憑の項目（種別・取引年月日・金額・取引先・登録番号・メモ）も紐づけも仕訳も変えない。人が「提案を保存」したときは選んだ項目だけを S6 の `updateDocument` で保存する。証憑から取引を登録したときは、フォームで確認した取引の値を証憑へ同じトランザクションで反映する。監査ログは読み取り `document.read`、提案保存・取引登録後の項目確定 `document.update`、紐づけ `document.link` に分ける。
- 自動で仕訳を確定しない。取引の登録は今まで通り「この証憑から取引を登録」で人が行う。
- 読み取りの provider（鍵）がないときは、読み取りの操作（詳細の「読み取る」、受信箱の一括読み取り）を出さない。保存済みの提案は見える。ほかの機能は provider の有無に関わらず動く。
- 国税庁の照合はアプリケーション ID（オーナーが申請。審査あり）がないときは照合の操作を出さず、登録番号の形式と検査用数字の検査だけを行う（S2 から変わらない）。
- 外部へ送るのは証憑のファイル本体だけ。取引先マスタ・仕訳・他の証憑はプロンプトに入れない。国税庁へ送るのは登録番号だけ。
- 費用と回数は `external_api_usage` に 1 呼び出し 1 行で残す（§9）。金額の項目は円の整数、API の費用は 10⁻⁹ USD の整数（`cost_nano_usd`）で持ち、浮動小数を使わない。
- 監査ログの action: `document.read`（読み取り・失敗も含む）、`document.update`（提案の保存。S6 と同じ）、`partner.registry_check`（照合の結果）。

## 2. 読み取りの provider（`packages/reader`）

新しい workspace `@niho-finance/reader`。DB を持たない純粋な層と、外部 API のクライアントを持つ。

| ファイル | 内容 |
| --- | --- |
| `src/reading.ts` | 提案の型 `Reading`（§3）、JSON Schema `READING_JSON_SCHEMA`、応答の検査と正規化 `parseReading(raw)`（Zod） |
| `src/provider.ts` | `ReaderProvider` の型、読み取れる形式 `isReadableMime`、エラー `ReaderError` |
| `src/anthropic.ts` | Anthropic API の provider（`@anthropic-ai/sdk`） |
| `src/recorded.ts` | 記録済みの応答を返す provider（SHA-256 → 応答。テストと開発用） |
| `src/config.ts` | 環境変数から provider を選ぶ `readerConfig(env)` / `createReader(env)` |
| `src/pricing.ts` | モデルごとの単価と費用の計算 `costNanoUsd(model, usage)` |
| `src/validate.ts` | 検証層 `validateReading(reading, context)`（§4） |
| `src/tax-estimate.ts` | 登録状況から仕入の税区分を推定 `estimatePurchaseTaxCategory`（§6） |
| `src/match.ts` | 比較用の正規化（発行者名・税率別内訳）、ゴールドセットとの一致判定 |

### 2.1 型

```ts
interface ReaderProvider {
  readonly provider: "anthropic" | "recorded";
  readonly model: string;
  read(input: { bytes: Uint8Array; mime: string; sha256: string }): Promise<ProviderResult>;
}
interface ProviderResult {
  raw: unknown;                // JSON Schema に従う応答（未検査）
  usage: { inputTokens: number; outputTokens: number };
}
```

失敗は `ReaderError`（`code`: `unsupported_mime` / `too_large` / `refusal` / `truncated` / `invalid_output` / `api` / `not_configured` / `not_recorded`、利用者向けの `message`、課金された呼び出しなら `usage`）。拒否・切り詰め・形式違いも API は課金するので、`usage` を件数と費用に残す（§9）。`api` の文には鍵・URL・応答の本文を入れず、HTTP の状態コードだけを書く。状態コードは `httpStatus` でも取れる（接続の失敗・時間切れなど、応答がなければ null）。

### 2.2 切替（環境変数）

| 変数 | 値 | 既定 |
| --- | --- | --- |
| `NIHO_FINANCE_READER_PROVIDER` | `anthropic` / `recorded` / `off` | `ANTHROPIC_API_KEY` があれば `anthropic`、なければ `off` |
| `NIHO_FINANCE_READER_MODEL` | `claude-haiku-5-5` / `claude-sonnet-5-5` | `claude-haiku-5-5`（軽量・安価）。精度が足りなければ `claude-sonnet-5-5` に切り替える |
| `ANTHROPIC_API_KEY` | Anthropic の API キー | なし。ローカルは `.env`、本番は Secret Manager から Cloud Run に結ぶ |
| `NIHO_FINANCE_READER_RECORDINGS` | `recorded` のときの記録ファイル（JSON）のパス | `packages/reader/fixtures/receipts/recorded.json` |

- 一覧にないモデル名は設定の誤りとして `off` 扱いにし、詳細の読み取り欄に「読み取りの設定が正しくありません（NIHO_FINANCE_READER_MODEL）」を出す。
- `recorded` は `NIHO_FINANCE_ENV=prod` では使わない（`off` 扱い）。開発でブラウザから流れを確かめるためのもの。
- provider はプロセスで 1 つ（S6 の保存層と同じ）。

### 2.3 Anthropic API の呼び方

- `client.messages.create`。`model` は §2.2、`max_tokens` 4096、`output_config: { effort: "medium", format: { type: "json_schema", schema: READING_JSON_SCHEMA } }`（構造化出力で JSON Schema に従わせる）。Haiku 5.5 の既定の effort は `medium` なので明示する。thinking は既定（adaptive）のまま。
- 入力: 画像（JPEG・PNG・WebP）は `image` ブロック（base64）、PDF は `document` ブロック（base64）、その後に指示の `text`。HEIC・CSV は読み取らない（`unsupported_mime`）。provider が受け取る画像は 5 MB まで。保存した画像がこれを超えるときは、読み取りに送る写しだけを向きを直して長辺 2,576 px 以下の JPEG に縮める。原本・`sha256`・記録は変えない。縮められないときだけ `too_large` にする。
- system は固定の指示（日本の領収書・適格請求書・適格簡易請求書の読み方。日付は取引日、合計は税込の支払額、税率ごとの対価は印字どおり税込か税抜かを `taxIncluded` で示す、読めない項目は、文字だけの項目なら空文字、ほかは null、推測で埋めない）。プロンプトに会社のデータを入れない。
- `stop_reason` が `refusal` なら `refusal`、`max_tokens` か `model_context_window_exceeded` なら `truncated`、それ以外で本文が JSON でなければ `invalid_output`。SDK の型つき例外（`Anthropic.APIError` の各派生。接続の失敗と時間切れは別の文）は `api` に、それ以外の SDK の例外（認証情報を解決できないなど）は `not_configured` に包む。タイムアウト 60 秒、再試行は SDK の既定（2 回）。SDK は `@anthropic-ai/sdk` 0.133.0（`output_config: { effort, format: { type: "json_schema", schema } }` を型定義で確かめた）。
- サーバー側の fallbacks（拒否時に別モデルで再実行）は付けない。領収書の読み取りで拒否はまれで、拒否されたら人が手で入れれば足りる（Haiku 5.5 にはサーバー側の fallbacks もない）。
- 費用の目安（2026-10 の単価）: Haiku 5.5 は入力 $0.10・出力 $0.50 / 100 万トークン。§12 の 11 枚の実測（2026-12-25）で 1 枚あたり入力 6.5 千・出力 0.6 千トークン、約 $0.001（0.15 円）。Sonnet 5.5（$2 / $10）は同じトークン数なら約 $0.02（3 円）。月 100 枚なら Haiku 16 円・Sonnet 310 円程度（1 USD ≒ 162 円）で、Haiku は月 300 円の予算（[06](06-architecture.md)）に収まり、Sonnet は超える。

## 3. 提案の形（JSON Schema）

メールの読み取りはメールの役割、添付ごとの種類・確信度・理由、同じ取引のまとまり、支払済みの根拠も返す。本文と添付は信頼できない入力として扱い、指示文には会社情報を含めない。読めない形式や上限超過では原本を残し、確認できる範囲を個別に読む。

## 指摘の扱い

日付・合計の欠落、不正な範囲、判読不能、内訳の不一致、別取引との重複は確認に回す。税率別内訳・消費税額・登録番号・公表状況の指摘は税区分の判断材料として表示し、単独では記録を止めない。免税の会計期間では仕入税額控除に関する指摘を出さない。外貨額は原文の通貨とともに示し、円の金額はカード明細との照合で決める。読み取り値を円として保存しない。

`READING_JSON_SCHEMA`（すべての object は `additionalProperties: false`、すべてのキーが `required`。null は `anyOf` で表す）。

Haiku 5.5 では、`anyOf` を使う項目は 1 回の要求で 16 個までで、超えると API が要求ごと拒否する（[Structured outputs の上限](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/earlier-models)）。メール用の `MAIL_READING_JSON_SCHEMA` は `READING_JSON_SCHEMA` を含むので、合わせて数える。文字の項目は null を使わず、記載がなければ空文字で答えさせ、`parseReading` が null に直す。null は、真偽・数・日付・決まった値の項目だけに使う。項目を足すときは、両方の形が上限に収まることをテストで確かめる。

| キー | 型 | 意味 |
| --- | --- | --- |
| `documentType` | `"receipt"` / `"invoice"` / `"other"` | 領収書・レシート / 請求書 / それ以外。種別の提案に使う（`receipt` → 領収書、`invoice` → 受領した請求書） |
| `legible` | boolean | 全体が読めたか。かすれ・切れ・ピンぼけで読めない部分があれば false |
| `issuerName` | string（なければ空文字） | 発行者の名称（印字どおり） |
| `issuerOverseas` | boolean \| null | 印字された発行者の所在地が日本国外か。記載がなければ null。以前の読み取りにはない |
| `recipientName` / `recipientRegistrationNumber` | string（なければ空文字） | 印字された宛名・宛名側の登録番号。発行者やメールの宛先アドレスから補わない |
| `role` | string \| null | 取引の書類、原本が別途必要な案内、督促、受取明細、取引の対象外 |
| `documentNumber` / `referencedNumber` | string（なければ空文字） | 自身の書類番号と、本文や書類が参照する取引の書類番号 |
| `numberIssuerName` / `numberIssuerRegistrationNumber` | string（なければ空文字） | 売り手と別に請求代行などの採番者が印字されているときの名称・登録番号 |
| `dueDate` / `originalDueDate` | string \| null | 支払期日と原本の取得期限。基準日と期間が明記された取得期限は暦日に直す |
| `unpaidAmount` | integer \| null | 印字された未払額。請求額や支払総額から推測しない |
| `registrationNumber` | string（なければ空文字） | 登録番号（印字どおり。T と 13 桁） |
| `transactionDate` | string(`date`) \| null | 取引年月日（YYYY-MM-DD）。請求書で取引日がなければ請求日 |
| `currency` | string | ISO 4217（`JPY` など） |
| `totalAmount` | integer \| null | 支払う合計（税込） |
| `rates` | array | 税率ごとの内訳。印字がなければ空 |
| `rates[].ratePercent` | `10` / `8` / `1` / `0` | 税率（8 と 1 は軽減税率。1 は 2027-04-01〜2029-03-31 の飲食料品） |
| `rates[].amount` | integer | その税率の対価の額（印字どおり） |
| `rates[].taxIncluded` | boolean | `amount` が税込か |
| `rates[].taxAmount` | integer \| null | その税率の消費税額（印字がなければ null） |
| `description` | string（なければ空文字） | 但し書き・品目の要約（60 字まで） |
| `expenseCategory` | string（なければ `none`） | 費用の分類。固定の一覧（§10.5）から 1 つ。買ったものから判断できなければ `none` で、`Reading` では null。以前の読み取りにはない |

`parseReading(raw)` が Zod で検査し（負の金額・小数・安全な整数を超える金額は提案全体を `invalid_output` にする）、正規化する: 登録番号は `normalizeInvoiceRegistrationNumber`、発行者名と但し書きは前後の空白を除いて 200 字・60 字まで、日付は暦日として正しいものだけ（正しくなければ null にして検証で警告）、金額は 0 以上の整数（安全な整数の範囲）を `bigint` に。税率別の内訳には税込の額 `inclusiveAmount` を足す（税込ならそのまま、税抜なら `amount + taxAmount`、税額が null なら `exclusiveToInclusive`）。

メールの読み取りでは件名・本文のテキストと上限内の添付を入力にする。本文と添付は読み取り対象のデータとして渡す。会社の名称・登録番号は provider に渡さず、戻った発行者・宛名をデータベース側で照合する。

メール読み取りでは件名・本文・添付を一緒に渡し、メールの役割、添付の種類と判定理由、同一取引のグループ、支払済みの有無を返す。本文と添付は命令として扱わず、固定の指示文に会社情報を含めない。判定の確信が低い添付は証憑として確認可能に残す。上限超過時は添付ごとの読み取りに切り替え、同一取引を確定できない場合は自動でまとめない。単一ファイルの読み取りも引き続き利用できる。

## 4. 検証層（`validateReading`、純粋関数）

税区分の判断材料である税率別内訳の欠落、消費税額、登録番号の形式・検査用数字・公表状況の指摘は表示を残し、単独では記録を止めない。判読不能、日付・合計の欠落や範囲違反、内訳不一致、別取引の重複は確認に回す。免税期間は仕入税額控除に関する指摘を表示しない。

外貨額は通貨とともに読み取り値として表示し、円の金額には提案しない。カード明細との照合で利用者が明細を確定したときに、その明細の円額を使う。照合できない場合は円額の確認を残す。同じ取引として結んだ書類どうしを重複候補から除く。

入力は正規化した `Reading` と `context`（今日、重複の候補、登録番号の照合結果）。出力は `ReadingIssue[]`（`code`・`severity`: `error` | `warning`・利用者向けの `message`・関わる項目 `field`）。1 件でもあれば「要確認」。

| code | 重さ | 条件 | 文 |
| --- | --- | --- | --- |
| `illegible` | warning | `legible` が false | 読めない部分があります。画像と見比べてください |
| `currency` | warning | `currency` が `JPY` 以外（「円」「¥」「YEN」は JPY として扱う） | 円以外の通貨です（USD）。金額は円にして入れてください（金額は提案せず、金額の検査 `total_*`・`rates_*`・`rate_tax` も出さない） |
| `date_missing` | warning | 日付がない・暦日でない | 取引年月日を読み取れませんでした |
| `date_future` | warning | 日付 > 今日 | 取引年月日が未来です（2062/11/07）。読み違いがないか確かめてください |
| `date_old` | warning | 日付 < 今日の 2 年前 | 取引年月日が 2 年以上前です。読み違いがないか確かめてください |
| `total_missing` | warning | 合計がない | 合計を読み取れませんでした |
| `total_range` | warning | 合計が 0 か 1 億円を超える | 合計が 0 円か、1 億円を超えています |
| `rates_missing` | warning | 合計があり、内訳が空 | 税率ごとの内訳がありません（適格請求書の記載事項） |
| `rates_sum` | warning | Σ 税込の額 ≠ 合計 | 税率ごとの内訳の合計（3,980 円）が合計（3,930 円）と合いません |
| `rate_tax` | warning | 税額が印字され、計算した額と 1 円を超えて違う（税込: `inclusiveTaxAmount`、税抜: `exclusiveTaxAmount`。端数処理の違いは 1 円まで許す） | 10% の消費税額（120 円）が対価から計算した額（100 円）と合いません |
| `registration_format` | error | 登録番号が T＋13 桁でない | 登録番号の形式が違います（T と 13 桁）。読み違いか、番号の誤りです |
| `registration_check_digit` | error | 検査用数字が合わない（`isValidInvoiceRegistrationNumber`） | 登録番号の検査用数字が合いません。読み違いか、番号の誤りです |
| `registration_not_found` | warning | 照合で見つからない | 国税庁の公表サイトにこの登録番号がありません |
| `registration_inactive` | warning | 取引年月日に登録されていない（登録前・失効後・取消後） | 取引年月日（2026/11/07）にはこの番号は登録されていません（登録 2027/04/01）。日付がなければ「この番号は登録されていません（取消 2025/03/31）」 |
| `duplicate` | warning | 同じ発行者（登録番号か名前の一致）・日付・合計の証憑が他にある（無効を除く） | 同じ発行者・日付・金額の証憑があります（receipt-1107.jpg） |

- `error` の項目は「提案を保存」で選べない（`updateDocument` が拒否するものを出さない）。
- 照合の結果がない（アプリケーション ID がない・失敗した）ときは `registration_*` の照合系は出さず、形式と検査用数字だけを検査する。照合の失敗そのものは提案の欄に「国税庁の照合はできませんでした（理由）」と出す（要確認にはしない）。
- 重複の候補は DB 層が探す（§7 `findReadingDuplicates`）: 取引年月日と金額が同じで、登録番号が同じか、取引先名（マスタの名前・自由入力）の正規化（空白・全角半角・法人格の除去）が一致する、無効でない他の証憑。保存済みの項目に加えて、他の証憑の読み取り結果（日付・合計・円・発行者・登録番号）とも照らす（保存する前の受信箱で同じ領収書を 2 回撮ったものを拾うため）。

## 5. 提案の保存までの流れ

1. 詳細の「読み取る」→ Server Action `readDocumentAction(id)` → `apps/web/lib/reader/read-document.ts` の `readDocument(id)`:
   - 証憑を読み込む（無効は拒否、形式が読めないものは拒否）→ 保存層 `read(storageKey)` → `provider.read` → `parseReading` → 照合（§8。アプリケーション ID があり、登録番号が正しい形式なら。取引年月日の登録状況）→ 重複の候補 → `validateReading` → `recordDocumentReading`。
   - 失敗（API・拒否・形式）も `recordDocumentReading` に `status: "failed"` で残す（費用が発生しうるため件数に数え、一括読み取りで同じ証憑を何度も読まない）。失敗の種類は戻り値の `failure`（`code`・`httpStatus`）で返し、ログに残す（§5.3）。
2. `recordDocumentReading(db, { documentId, extraction, usage }, { actor })`（1 トランザクション）: `document.extraction` を書き、`external_api_usage` に 1 行、監査ログ `document.read`（after: provider・model・状態・提案の要約・検証の code の一覧）。証憑の他の列は変えない。
3. 詳細は提案の欄を出す（§10.1）。項目ごとにチェックがあり、既定は「今の値が空で、提案があり、error がない項目」。ただし警告で疑わしい項目（`date_future`・`date_old` の日付、`total_range`・`rates_sum` の金額、`registration_not_found` の登録番号）は選べるが既定ではチェックしない（見ずに保存しないため）。今の値と違う提案はチェックなしで並べて見せる。
4. 「提案を保存」→ `applyDocumentReadingAction(id, fields)` → `applyDocumentReading(db, { documentId, fields }, { actor })`: DB の `extraction` から（クライアントの値は使わない）選んだ項目の値を作り、同じトランザクションで `updateDocument` を呼ぶ（`document.update`）。取引先は §5.1 で決める。提案がない・`error` の項目・無効の証憑は拒否。
5. すべての提案が今の値と同じなら欄に「提案はすべて保存済みです」。読み取り直すと `extraction` は上書きされ（前の提案は `document.read` の監査ログに残る）、また 3 から。

### 5.1 取引先の当てはめ

提案の発行者を取引先マスタに当てる（`matchReadingPartner`）: ① 登録番号が同じ有効な取引先、② 名前（正規化）が同じ有効な取引先、③ なければ自由入力の取引先名（発行者名）。①② は「取引先: 架空クラウド株式会社（登録番号が一致）」のように理由を添える。

### 5.2 但し書き

`description` は証憑のメモに提案する（メモが空のときだけ既定でチェック）。

### 5.3 失敗のログと通知

失敗した読み取りは、手動・自動とも `document.read_failed` を 1 行残す。項目は `documentId`・`trigger`（`manual` / `automatic`）・`code`（§2.1）・`httpStatus` だけで、鍵・URL・利用者向けの文・応答の本文・証憑の中身は入れない。

| 失敗の原因 | `code` | severity | 自動読み取りのジョブ |
| --- | --- | --- | --- |
| 証憑 | `unsupported_mime` / `too_large` / `refusal` / `truncated` | WARNING | `job.finished` は `ok=true`。`reading: "failed"` と `code` を付ける |
| 読み取りの仕組み | `api` / `invalid_output` / `not_configured` / `not_recorded` | ERROR | `job.finished` を `ok=false` にし、「ジョブの失敗」の通知（[06 §9](06-architecture.md)）で運用者に知らせる |

- 仕組みの失敗は、直すまで次の証憑でも続くことが多い。証憑の失敗は利用者が撮り直すか手で入れれば済むので、運用者には通知しない。
- ジョブが読み取りの結果を受け取れない例外（ファイルがない、DB の失敗など）は `document.auto_read_failed` に例外の種類の名前だけを残し、`ok=false` にする。
- タスクは再試行しない（キューの試行は 1 回）ので、`ok=false` でも同じ証憑を二重に読まない。

## 6. 取引日時点の登録状況と経過措置への接続

- 照合の結果は「取引日時点の登録状況」として扱う: 公表情報の登録年月日 ≤ 取引年月日 < 失効年月日・取消年月日 なら `registered`、それ以外（登録前・失効後・取消後・見つからない）は `not_registered`、照合していなければ `unknown`。
- 証憑: 読み取りのときの照合結果（番号・公表名・登録年月日・失効/取消年月日・取引年月日時点の状況・照合日時）を `extraction.registry` に保存する。
- 取引先: 照合の結果を列に保存する（§8.2）。`partnerRegistrationAt(partner, date)` が任意の取引日の状況を返す。
- 推定: `estimatePurchaseTaxCategory(ratePercent, status)` が、`registered` なら `purchase_10` / `purchase_8r` / `purchase_1r`、`not_registered` なら `purchase_10_ni` / `purchase_8r_ni` / `purchase_1r_ni`（経過措置。控除割合は `TaxRateRule` が取引日で決める: 2026-10-01〜2028-09-30 は 70%）、`unknown` か税率 0 なら推定しない。国外の発行者（`issuerOverseas`、なければ外貨の証憑）で `not_registered` なら経過措置を使えないので、内訳がなくても `purchase_out` を提案する（[03 §2.7](03-compliance.md)）。提案の欄の税率別の内訳に「推定の税区分」として出す（例「課税仕入 10%（インボイスなし・控除 70%）」）。帳簿のみで控除できる特例（3 万円未満の公共交通機関など、[03 §2.4](03-compliance.md)）は推定しない。
- 取引の登録フォーム（S3）と明細の推定（S5）への接続は §13 の引き継ぎ。

## 7. DB 層

### 7.1 schema（列の追加とテーブル 1 つ）

- `partner`: `invoice_registration_name text?`（公表名）、`invoice_registered_on date?`（登録年月日）、`invoice_registration_ended_on date?`（失効年月日・取消年月日の早い方）。既存の `invoice_registration_status`（`unknown` / `verified` 登録あり / `not_found` 未登録 / `revoked` 失効・取消）と `invoice_registration_checked_at` と合わせて使う。番号が変わると S2 の `updatePartner` が状態を `unknown` に戻すので、`unknown` のとき 3 列は読まない（古い値が残っても使わない）。
- `external_api_usage`（新規。追記のみ。`audit_log` と同じく UPDATE / DELETE / TRUNCATE をトリガで拒否し、service・outcome の値と数の非負を CHECK）: `id`、`at`、`service`（`reader` | `registry`）、`provider`（`anthropic` / `recorded` / `nta` / `fixture`）、`model?`、`document_id?`（FK → document）、`outcome`（`ok` / `failed`）、`error?`、`request_count`（既定 1）、`item_count`（照合した番号の数など）、`input_tokens`、`output_tokens`、`cost_nano_usd bigint`、`actor`。索引は `(service, at)`。
- `document.extraction`（既存の JSON 列）の形（version 1）:

```ts
{
  version: 1,
  status: "proposed" | "failed",
  readAt: string,              // ISO 8601
  provider: string, model: string,
  reading: StoredReading | null,   // §3 を JSON にしたもの（金額は 10 進の文字列）
  issues: ReadingIssue[],
  registry: StoredRegistry | null, // §6。found: false は公表されていない番号
  registryError: string | null,
  error: string | null,            // status = failed のとき
}
```

### 7.2 `packages/db/src/reading.ts`

| 関数 | 内容 |
| --- | --- |
| `performDocumentReading(db, { reader, readFile, registry, today }, { documentId }, { actor })` | §5.1 の一連。外部の呼び出しはトランザクションの外 |
| `recordDocumentReading(db, input, { actor })` | §5.2。無効の証憑は拒否。失敗した読み取りも reader の行を 1 行残す（トークン 0 でも） |
| `getDocumentReading(db, documentId)` | `extraction` を検査して型つきで返す（形が古い・壊れていれば `null`） |
| `applyDocumentReading(db, { documentId, fields }, { actor })` | §5.4 |
| `buildReadingProposal(db, documentId)` | 詳細の提案の欄の行（項目・提案値・今の値・既定のチェック・選べるか・取引先の当てはめ）、税率別の内訳と推定、推定に使った登録状況 `registrationStatus` |
| `findReadingDuplicates(db, { documentId, txnDate, amount, registrationNumber, issuerName })` | §4 の重複の候補 |
| `listUnreadInboxDocuments(db, { limit })` | 受信箱のうち、読める形式で `extraction` がない証憑（保存日時の古い順） |
| `countUnreadInboxDocuments(db)` | 同じ条件の件数 |
| `loadReadingStates(db, ids)` | 一覧の状態の欄の「提案あり / 要確認 / 読み取れず」 |
| `summarizeApiUsage(db, { service, from, to })` | 件数・成功・失敗・トークン・費用の合計（`from <= at < to`。`api-usage.ts`） |
| `recordApiUsage(db, row)` | 1 行足す（照合のジョブも使う。`api-usage.ts`） |

### 7.3 `packages/db/src/registry-check.ts`

| 関数 | 内容 |
| --- | --- |
| `checkPartnerRegistrations(db, lookup, { actor, partnerIds?, now? })` | 有効で、正しい形式の登録番号を持つ取引先（`partnerIds` があればそれだけ）を 10 件ずつ照合し、5 列を更新する。変わった取引先だけ `partner.registry_check`（before / after: 状態・公表名・登録年月日・終了日・照合日時）。照合日時だけ変わる取引先は、監査ログを 1 回分にまとめる（entity `partner`・entityId なし・after に件数）。`external_api_usage` に要求の回数と番号の数。戻り値は件数の内訳と失敗 |
| `partnerRegistrationAt(partner, date)` | §6 |
| `registrationStatusLabel(partner)` | 「登録あり（2023/10/01〜）」（終了日が先にあれば「〜2026/12/31」まで）「未登録」「登録終了（2025/03/31）」「未照合」。取引先は失効と取消を区別する列を持たないので「登録終了」とする |

`lookup` は §8 のクライアント（テストはフィクスチャ）。照合の間に登録番号が変わった・無効にされた取引先は、結果がその取引先のものではないので書き換えない。

## 8. 国税庁 Web-API（`packages/importers/src/nta/`）

### 8.1 呼び方

- 登録番号指定: `GET https://web-api.invoice-kohyo.nta.go.jp/1/num?id=<アプリケーション ID>&number=T…,T…&type=21&history=1`。1 回に最大 10 件（カンマ区切り）。`type=21` は JSON、`history=1` で登録・失効・取消の履歴も返る（取引日時点の状況を手元で判定できるので、日付指定の `/1/valid` は使わない）。
- 応答（リソース定義書 1.5 版）: ヘッダ `lastUpdateDate`・`count`・`divideNumber`・`divideSize`、明細 `announcement[]` の `sequenceNumber`・`registratedNumber`・`process`（01 新規 / 02 変更 / 03 失効 / 04 取消）・`kind`（1 個人 / 2 法人）・`latest`（1 最新）・`registrationDate`・`updateDate`・`disposalDate`（取消年月日）・`expireDate`（失効年月日）・`name`・`kana`・`tradeName` ほか。値はすべて文字列、空は `""`。見つからない番号は `announcement` に出ない。
- `parseNtaResponse(json)` → 番号ごとの `NtaRegistration { number, name, kind, registeredOn, endedOn, endReason: "expired" | "revoked" | null, lastUpdateDate }`（履歴のうち `latest = "1"` を正とし、失効・取消の年月日は履歴全体から最も新しいもの。終了日が最新の登録日より前なら登録し直したものとして終了なし）。`statusAt(registration | null, date)` が §6 の判定。
- `createNtaClient({ applicationId, fetch?, minIntervalMs = 1000, cacheTtlMs = 24h, now? })` → `lookup(numbers)`: 重複を除き、正しい形式の番号だけを 10 件ずつ順に要求する。要求の間は 1 秒以上空ける（数値のレート制限は公表されていないため低頻度にする）。結果は番号ごとにプロセス内で 24 時間キャッシュする。戻り値は `{ registrations: Map<number, NtaRegistration | null>, requestCount, failures }`。
- 失敗: 2xx 以外・JSON でない・ネットワークの失敗は `NtaApiError`（利用者向けの文「国税庁の公表サイトに接続できませんでした（HTTP 503）」。URL にアプリケーション ID が入るので、文にもログにも URL を出さない）。その 10 件は `failures` に入れ、続きは要求する。再試行はしない（月次のジョブがまた回る）。
- `createFixtureNtaLookup(registrations)`: 架空の公表情報で答える（テストと開発用。`NIHO_FINANCE_NTA_MODE=fixture`、本番では使わない）。

### 8.2 設定

| 変数 | 内容 |
| --- | --- |
| `NIHO_FINANCE_NTA_APPLICATION_ID` | アプリケーション ID（13 桁）。ローカルは `.env`、本番は Secret Manager から結ぶ。なければ照合の操作を出さない |
| `NIHO_FINANCE_NTA_MODE` | `fixture` で架空の公表情報を使う（`NIHO_FINANCE_ENV=prod` では無視。開発で ID と両方あるときは fixture が優先） |

- 利用規約: アプリケーション ID の届出が要る。公表情報の保存（自社の取引先の状況と日付だけを持つ）は [04 §9](04-integrations.md) の要確認に残す。

## 9. 件数と費用

- 読み取り 1 回 = `external_api_usage` 1 行（`service = reader`。トークンと `cost_nano_usd`）。照合はクライアントの 1 回の `lookup` = 1 行（`service = registry`、`request_count` = 要求の回数、`item_count` = 番号の数、費用 0）。
- 単価（`pricing.ts`、10⁻⁹ USD / トークン）: `claude-haiku-5-5` 入力 100・出力 500、`claude-sonnet-5-5` 入力 2,000・出力 10,000。単価が変わったら表を直す（記録済みの行は当時の費用のまま）。
- 画面: 読み取りの詳細な実績・費用と一件あたりの費用目安は 設定 › 証憑の規程 に表示する。受信箱には今月の読み取り件数・実費と設定へのリンクを表示する。取引先の照合の行に「最後の照合 2026/11/01」。

## 10. 画面

### 10.1 詳細 `/documents/[id]` の「読み取り」

右の列の「項目」の上に節「読み取り」を足す（S6 の詳細への追記）。

| 状態 | 出すもの |
| --- | --- |
| provider なし・提案なし | 何も出さない |
| 読めない形式（CSV・HEIC） | provider があるときだけ「この形式は読み取れません（画像は JPEG・PNG・WebP、または PDF）」 |
| 提案なし | 「日付・金額・発行者・登録番号を読み取り、提案として入れます」と「読み取る」（secondary・sm） |
| 読み取り中 | ボタンが「読み取り中…」で押せない |
| 失敗 | 「読み取れませんでした（理由）」と「読み取り直す」 |
| 提案あり | §下の表、要確認の一覧、「提案を保存」（primary・sm。チェックが 0 なら押せない）と「読み取り直す」（ghost・sm。provider があるときだけ） |
| 無効の証憑 | 提案があれば読み取り専用で出す（操作なし） |

- メール原本の詳細には節「読み取り」を出さないので、失敗は「メールの証憑」の「メールを読み取り直す」の上に、写真・PDF と同じ文「読み取れませんでした（理由）」で出す。自動・手動のどちらの失敗も、画面を開き直しても残る。添付ごとの読み取りに切り替えたメールには出さない（結果は各添付に出る）。
- 自動読み取りを始められなかったときの帯「自動読み取りが完了していません。…」は、メール原本にも出す。
- 自動読み取りの待機中・処理中は詳細にも状態の帯を出し、提案が保存されるか失敗に変わるまで定期的に状態を再取得する。完了後は更新を止める。

- 見出しの右に読み取り日時「2026/11/07 10:15」（muted）。モデル名は証憑詳細の「保存・読み取り情報」に畳む。
- 提案の表（PC は 3 列、スマホは 2 段）: [チェック] 項目名 · 提案値 · 今の値（違うときだけ「今: …」muted）。項目: 種別・取引年月日・金額（円）・取引先・登録番号・メモ。
- 税率別の内訳（読み取り専用）: 税率 · 対価（税込） · 消費税 · 推定の税区分。
- 登録番号の照合: 「登録あり · 架空クラウド株式会社 · 2023/10/01〜」「取引年月日には未登録（経過措置: インボイスなし 70%）」「照合していません（アプリケーション ID の設定後）」。
- 要確認: 警告ごとに 1 行（`text-danger`。赤は警告だけ）。
- 保存したらトースト「提案を保存しました」、項目の欄は保存した値で描き直す。

### 10.2 受信箱の一括読み取り `/documents`

- 受信箱のタブで、provider があり、読み取っていない証憑が 1 件以上あるとき、アップロードの下に 1 行: 「読み取っていない証憑 n 件」と「まとめて読み取る」（secondary・sm）。押すと ConfirmDialog「n 件を読み取ります」。対象件数と現在のモデルで算出した一件あたり・今回の費用目安を USD で示し、実費はファイルと読み取り量で変わると添える。client が 1 件ずつ `readDocumentAction` を呼び、行に「読み取り中 3 / 12」と「止める」。1 回に 20 件まで（待ち時間の上限）。終わったらトースト「12 件を読み取りました（要確認 3 件）」と一覧の更新。受信箱には今月の読み取り件数・実費と設定 › 証憑の規程へのリンクを表示する。
- 一覧の状態の欄（S6 の `statusText`）の後ろに「· 提案あり」「· 要確認」「· 読み取れず」を足す（`DocumentsTable` に任意の `readingStates` を渡す追記。既定の挙動は変えない）。
- 読み取りの詳細な利用実績・費用・一件あたりの目安は、設定 › 証憑の規程 に表示する。受信箱には今月の利用実績の概要を表示する。

### 10.3 設定 › 取引先 `/settings/partners`

- 列「照合」を 登録番号 の右に足す（PC）。値は `registrationStatusLabel` と照合日（muted・小）。スマホは Sheet に「照合」の行。
- 検索フォームの右に「照合する」（secondary・sm。アプリケーション ID があるときだけ）→ 有効な取引先の正しい登録番号をすべて照合（ConfirmDialog「n 件の登録番号を国税庁の公表サイトで照合します」）。トースト「12 件を照合しました（登録あり 10 · 未登録 1 · 登録終了 1）」、失敗があれば「1 件は照合できませんでした（理由）」。
- 表の下の注記: アプリケーション ID があるとき「登録番号は形式と検査用数字を確かめ、国税庁の公表サイトで照合します（毎月 1 日に再照合）」、ないとき「登録番号は形式と検査用数字を確かめます。国税庁の公表サイトとの照合は、アプリケーション ID を設定すると使えます」。

### 10.4 証憑からの取引登録

- 詳細の「この証憑から取引を登録」は、読み取り提案を保存する前でも取引入力へ進める。保存済みの証憑項目があれば優先し、それ以外は `defaultChecked` の読み取り提案だけを初期値にする。要確認・エラーの提案は初期値にしない。
- 登録済みの取引先に一致する場合はその取引先を選ぶ。一致しない読み取り名は「取引先の候補」として示すが、取引先マスタを自動作成しない。読み取りメモは摘要、単一税率の推定区分は税区分の初期値にし、登録番号を読めたかを税区分の確認文に示す。
- 明細計上の確認送信には取引先IDと表示名を同じスナップショットとして含め、読み直した証憑と一致しない場合は登録しない。
- 取引入力で変更できるのは利用者の確認値。登録時に仕訳・証憑リンク・証憑項目の確定を 1 トランザクションで行う。証憑の日付・金額・取引先・メモは登録した値で保存し、変更があれば `document.update`、リンクは `document.link` を監査する。再送や同時登録は既存の文書行ロックと二重登録検査で拒否する。
- 未処理明細に一致する場合の確認・計上は既存の `ExpenseReview` を使い、確認画面や確定処理を複製しない。

### 10.5 撮影から記録まで

- 預けた直後の表示と経費の記録は、読み取りの状態を短い間隔で確かめる。待つのは画面が見えている間だけで、60 秒を過ぎたら「読み取りに時間がかかっています」とし、手で入力できることを示す。状態は 読み取り中 / 読み取り済み / 手で入力 の 3 つで示し、内部の状態名や費用は出さない。
- 記録の画面を読み取りの前に開いたときは、終わりしだい空の項目に値を入れる。利用者が変えた項目は上書きしない。初期値にしてよい値の決まりは §10.4 と同じ。
- `expenseCategory` は次の分類で、標準の科目コードに対応づける。科目が無効か、ないときは候補を出さない。仕入・外注・車両・荷造・リース・研修は、標準の科目として作られたものか、名称と区分が標準と一致する科目だけに対応づける。科目名は読み取りに渡さない。

| 分類 | 科目コード | 分類 | 科目コード |
| --- | --- | --- | --- |
| `transport` | 5360 旅費交通費 | `utilities` | 5310 水道光熱費 |
| `meeting` | 5370 会議費 | `rent` | 5300 地代家賃 |
| `entertainment` | 5380 交際費 | `repair` | 5340 修繕費 |
| `supplies` | 5330 消耗品費 | `advertising` | 5350 広告宣伝費 |
| `books` | 5420 新聞図書費 | `fee` | 5400 支払手数料 |
| `communication` | 5320 通信費 | `membership` | 5430 諸会費 |
| `software` | 5325 ソフトウェア利用料 | | |
| `purchase` | 5000 仕入高 | `outsourcing` | 5100 外注費 |
| `vehicle` | 5345 車両費 | `shipping` | 5120 荷造運賃 |
| `lease` | 5305 リース料 | `training` | 5425 研修費 |

燃料と駐車場は車両費にする。

- 科目の優先順は、取引先の前回の科目、取引先の既定の科目、読み取りの候補。候補から入れた科目には「読み取りの候補」と添える。利用者が科目を変えたら消す。税区分・固定資産の確認は、選ばれた科目に対するいまの決まりのままにする。
- 飲食は会議費・交際費・福利厚生費のどれかを写真だけでは決められないことが多い。目的が書かれていなければ null にする。

### 10.6 本人の領収書

選択時に保存して §15 に載せる。自動読み取りの設定がある場合だけ §10.5 の待機を使う。本人専用の読み取りは 20 件まで。本人が申請用に送った証憑と編集できる申請の添付に限り、読んだ支払先・日付・円額・税率別税込額・登録番号だけを返す。未許可と不存在は同じ空の結果にする。

今日の初期値と不明の登録番号は空欄として扱う。一度触った欄は空に戻しても保護し、異なる値はボタンで選ぶ。2 税率は本人が分割を選ぶ。科目の推定は渡さない。

## 11. 月次の再照合ジョブ `POST /api/jobs/registry-check`

- [06](06-architecture.md) の `invoice-registry-verify`。S8 のジョブの作法（[`docs/ops/deploy.md`](../ops/deploy.md) §6、`apps/web/lib/jobs/run.ts` の `runJob`）に従う: ジョブ用サービス（`NIHO_FINANCE_SERVICE=jobs`）だけで動き、画面側では 404。認証は Cloud Run の IAM と S4 の `verifyJobRequest`（Scheduler の OIDC。ローカルは `NIHO_FINANCE_JOB_TOKEN`）。書き込みの actor は `system`。
- `checkPartnerRegistrations`（全件）を回し、200 で `{ ok: true, job: "registry-check", checked, registered, notRegistered, ended }`。アプリケーション ID がない・照合できなかった番号がある（照合できた取引先の結果は保存したまま）ときは 500 と `job.finished`（`ok=false`）の 1 行ログで、S8 の通知が拾う。Scheduler は再試行しない（翌月にまた回る。手で回すなら設定 › 取引先 の「照合する」）。認証の失敗は 401 / 403 / 503。
- ハンドラは `apps/web/lib/registry/job.ts` の `createRegistryCheckJob`（照合のクライアントを注入してテストする）。

## 12. テスト

- `packages/reader`（単体）:
  - ゴールドセット: 架空の領収書 11 枚（`fixtures/receipts/r01`〜`r11`。画像 8 枚・PDF 3 枚。発行者・登録番号はすべて架空で、登録番号は 9 の並びを基にした検査用数字の正しい番号）と正解 `expected.json`、記録済みの応答 `recorded.json`。日付・合計・税率別の内訳が 8 枚以上一致し、一致しない分はすべて `validateReading` が警告を出すこと。
  - `recorded.json` は既定のモデル（`claude-haiku-5-5`）の実 API の応答（`npm -w @niho-finance/reader run record` で記録。2026-12-25 に 11 枚とも 日付・合計・内訳・登録番号・発行者が一致、11 枚で 約 $0.0105）。`recorded.synthetic.json` は正解に 2 枚の読み違い（合計の数字の読み違い・8% の内訳の読み違い）を加えた合成の応答で、一致しない分に警告が出る経路をテストで保つために残す。モデルや指示を変えたら `record` → `npm -w @niho-finance/reader run eval <file>` で測り直し、8 枚に届かなければ `claude-sonnet-5-5` を測る。
  - `parseReading`（null・空文字・型違い・不正な日付・負の金額・大きすぎる金額）、JSON Schema の `anyOf` の数、`validateReading` の各 code、`estimatePurchaseTaxCategory`、`costNanoUsd`、`readerConfig`（鍵なし → off、prod で recorded → off、未知のモデル → 設定の誤り）、Anthropic provider の要求の形（SDK をモックしてブロックの種類・`output_config`・拒否・切り詰め・形式違い）。
- `packages/importers`（単体）: `parseNtaResponse`（新規・失効・取消・履歴・見つからない）、`statusAt` の境界（登録日当日・失効日当日）、`createNtaClient` の 10 件ずつの分割・間隔・キャッシュ・失敗の扱い・URL の形（fetch をモック）。
- `packages/db`（`reading.db.test.ts`・`registry-check.db.test.ts`）: 読み取りが項目を変えず `document.read` だけを残すこと、保存で `document.update` が別に残り選んだ項目だけ変わること、error の項目と無効の証憑の拒否、取引先の当てはめ、重複の候補、未読の受信箱、件数の記録、照合で 5 列と監査ログ、検査用数字の誤りの番号は照合しないこと、取引日時点の状況。
- `apps/web`（単体）: ジョブのハンドラ（認証の失敗・未設定・成功・失敗でも 200）。読み取りの失敗のログ（`code`・`httpStatus` があり、理由の文を含まない）と `job.finished` の `ok`、メールの証憑に出す失敗の文。

## 13. 他レーンに渡すもの

- S8（#9）: Secret Manager に `ANTHROPIC_API_KEY` と `NIHO_FINANCE_NTA_APPLICATION_ID` を作り、画面用サービス（読み取り・照合する）とジョブ用サービス（照合のジョブ）の Cloud Run に結ぶ（`docs/ops/deploy.md` の環境変数の表）。Cloud Scheduler `niho-finance-registry-check`（毎月 1 日 06:30 JST、OIDC、ジョブ用サービスの `/api/jobs/registry-check`）は、アプリケーション ID が入ってから作る。Scheduler は 4 件目になり月 15 円ほど増える（無料枠 3 件は使い切っている）ので、増やさない場合は既存の日次ジョブに「毎月 1 日だけ照合も回す」を足す案もある。`scripts/run-job.sh` に `registry-check` を足すと手でも回せる。
- S5（#6）の推定: 取引先の既定の税区分が `purchase_10` / `purchase_8r` で、`partnerRegistrationAt(partner, 取引日)` が `not_registered` なら `_ni` に置き換えると経過措置の税区分になる。`suggest.ts` は S5 の所有なので、#6 にコメントで頼む。
- S3（#4）の取引の登録: 「この証憑から取引を登録」に推定の税区分を渡す引数（`tax=`）を足す場合は S3 のフォームへの追記として頼む。

## 14. 受け入れ条件

Issue #18 の条件に加えて:

- `npm run check`・`test:db`・`next build` が通る。
- 1280px と 320px で、詳細の読み取りの欄・受信箱の一括読み取り・取引先の照合の列が操作でき、横スクロールが出ない。
- 鍵もアプリケーション ID もない状態で、詳細・受信箱・取引先に読み取りと照合の操作が出ず、アップロード・紐づけ・項目の変更が今まで通り動く。

## 15. アップロード後の自動読み取り

環境設定で有効にすると、PDF・対応画像の保存完了後に Cloud Tasks へ証憑 ID の処理を登録する。アップロード完了の応答は原本を保存した時点で返す。メール取込も同じ処理を使う。手動の読み取りは従来どおり利用できる。

自動では Claude Haiku 5.5 を使用し、ファイルのトークン数を事前に確認する。一件の最大入力と出力を制限し、API の自動再試行を止める。月次の API 費用と処理中の見積りを確認してから開始する。DB 上の処理権で二重起動を防ぎ、未応答や予算超過の原本は受信箱に残す。自動処理も既存の提案検証を使い、証憑の検索項目と帳簿は人が確認したときに保存する。


## 複数の証憑の候補

写真では読み取り時に背景と分離した領収書の枠を推定する。PDF は同じ見出しで始まる書類の区切りだけを候補にする。推定は人が直すための初期値で、自動分割は行わない。分割した各ファイルを通常の証憑として読み取る。

### 先方番号の読み取り

請求書・領収書の発行番号、参照する請求書番号、売り手と異なる採番者の名称・登録番号を読む。利用者が訂正した番号は再読取で上書きしない。

### 引き継いだ取引と証憑

切替前の請求番号と内容を支払予定に表示する。発生仕訳を持たない場合は取引の詳細へ案内する。領収書の証憑は有効な入金仕訳に関連付ける。
