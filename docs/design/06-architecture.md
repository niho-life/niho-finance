# 06. 技術構成

NIHO アプリと同じ技術（TypeScript / Next.js / Prisma / PostgreSQL / GCP Cloud Run）で、1 社・JPY・従業員 10 人までの Web アプリとして作ります。マルチテナントは対象外です。台帳のコアはフレームワークに依存しないパッケージに分け、単体テストで不変条件を守ります。

## 1. モノレポ

npm workspaces。コマンドは `npm -C <dir> ...`。

| パス | 役割 | 依存 |
| --- | --- | --- |
| `packages/ledger` | 仕訳の検証・登録・取消、残高と試算表の計算、税区分と消費税の計算、締め、連番。純粋な TypeScript。I/O なし | なし |
| `packages/importers` | 銀行・カード CSV のパーサ（形式ごとに 1 モジュール＋ゴールデンテスト）、Stripe の balance transaction 取得と明細への変換、重複判定 | `ledger`（型） |
| `packages/reports` | 仕訳帳・総勘定元帳・試算表・月次推移・セグメント PL・決算書・財務諸表 CSV・freee/弥生 CSV・beancount の生成 | `ledger` |
| `packages/db` | Prisma schema、migration、リポジトリ層（仕訳の原子的な登録、監査ログの追記、明細の取込と Stripe の同期） | Prisma、`importers`（取込の判別と変換。[12](12-imports.md)） |
| `packages/api` | 外に約束する操作の一覧。権限・二重登録の防止・HTTP の入口・OpenAPI の文書をここから作る（[27 §4](27-platform.md)） | `db`、`ledger` |
| `packages/install-check` | 取り付け前の診断。サーバーの確認（sh）と、判定の画面（1 ファイルの HTML）。[28](28-install-check.md) | なし |
| `apps/api` | `/api/v1` を受ける小さなサーバー。`packages/api` だけを載せ、1 ファイルにまとめて `node` で動かす | `api`、`db` |
| `apps/web` | Next.js（App Router）。画面、Server Actions、route handler（Stripe 同期・バックアップのジョブ入口）、PDF 生成 | 上の全部 |

`ledger` は DB を知らない。`db` が「仕訳を 1 トランザクションで書き、監査ログを追記し、連番を採る」責務を持つ。画面から直接 Prisma を呼ばない。

## 2. 主要な技術

| 領域 | 採用 | 理由 |
| --- | --- | --- |
| 言語 / ランタイム | TypeScript strict、Node 22 | NIHO アプリと同じ |
| Web | Next.js App Router、React、Tailwind | 画面と API を 1 つに。Server Actions で入力、route handler でジョブ |
| DB | PostgreSQL（ローカルは 16、本番は既存の Cloud SQL インスタンスの 15）、Prisma | 既存の運用知識。bigint・トランザクション・部分索引 |
| 検証 | Zod | 入力の境界で型を固める |
| PDF | `@react-pdf/renderer` または Playwright の印刷 | 請求書・決算書（v2）。日本語フォントを同梱 |
| CSV | 自前の小さなパーサ（RFC 4180・BOM・Shift_JIS は `TextDecoder`）＋ 形式ごとのモジュール | 銀行・カードの取込。依存を増やさない（[12 §3.2](12-imports.md)） |
| Stripe | `stripe` 公式 SDK、読み取り専用の制限付きキー | 2 アカウントを `Stripe-Account` ヘッダーまたは各アカウントのキーで読む |
| 読み取り（v2） | Claude の vision（画像 → 構造化 JSON） | 領収書の日付・金額・税率別内訳・登録番号。確信度つき |
| テスト | Vitest（単体・不変条件・ゴールデン）、Playwright（主要導線の最小限） | |
| ログ | pino → Cloud Logging | |

`packages/db` は Prisma ORM 7 と PostgreSQL driver adapter（`pg`）を使う。Prisma Client は `prisma-client` generator で `packages/db/src/generated/prisma` に生成し、アプリの import は `src/prisma.ts` に集約する。DB 接続は `createPrismaClient()` に集約し、渡された URL も含めて `niho_finance` の DB 名ガードを通す。各プロセスで共有する pool は最大 3 接続、接続待ちは 10 秒とする。これは Cloud Run 1 vCPU における Prisma 6 の既定 pool 上限と、トランザクションの最大待ち時間に合わせた値である。バックアップは generator が出力する完全なモデル定義を使い、列・主キー・自己参照の情報を検証する。Prisma の更新でデータベース schema や既存 migration は変更しない。

Prisma CLI と seed 用の `tsx` は migrate コンテナで実行するため実行時依存にする。生成にだけ使うgenerator helperや開発ツールはmigrateイメージに残さず、生成後に `npm prune --omit=dev` で除く。CI の本番依存監査はこの実行時依存セットを確認する。

## 3. 実行環境

| 環境 | 場所 | 用途 |
| --- | --- | --- |
| local | 各 Mac の Docker Postgres | 開発。シードは架空データ。本番の DB・バケット・秘密にはつながない（[§3.4](#34-環境の分離と通信の制限)） |
| prod | GCP Cloud Run（1 サービス）＋ Cloud SQL ＋ GCS | 本番。stg は置かない（1 ユーザーで、本番前の確認は local で足りる） |

### 3.1 GCP の配置

- プロジェクト: 既存の NIHO 本番プロジェクトに置く（請求先が同じ会社になるため）。将来分けたくなったら `pg_dump` と GCS のコピーで移せる。
- Cloud Run: 同じイメージから `niho-finance`（画面。IAP）と `niho-finance-jobs`（ジョブ。IAP なし、Cloud Run の IAM で Scheduler のサービスアカウントだけ）の 2 サービス（どちらも min 0 / max 1。[決定](../decisions/2026-10-28-jobs-service-without-iap.md)）。配備のたびに Cloud Run ジョブ `niho-finance-migrate` が migration を流す。コールドスタートは許容。
- Cloud SQL: 既存インスタンス（PostgreSQL 15、private IP のみ）に新しいデータベース `niho_finance` と専用ロール 2 つ（migration 用とアプリ用）を作る（追加の固定費なし）。アプリのロールには `audit_log`・`journal_line` への UPDATE / DELETE を与えない（`scripts/db/grants.sql`）。
- GCS: 証憑（オブジェクトのバージョニング ON、保持ポリシー 7 年）と日次エクスポート（保持ポリシー 10 年）の 2 バケット。名前はプロジェクトを前置するのでリポには書かない。アプリのサービスアカウントは作成と閲覧だけ（削除・上書き不可）。このほか、登録前の写真だけを置く仮置きのバケット（保持ポリシーなし、削除可。[13 §4.2](13-documents.md)）を持つ。
- Secret Manager: Stripe の制限付きキー、DB 接続（ロールごと）、メールのアプリパスワード、銀行 API のキー、個人情報の暗号鍵。個人情報の鍵セットはバージョンを固定して画面とジョブの両サービスに渡す。発行と更新は `docs/ops/secrets.md`。
- Cloud Scheduler: 5 分ごとの tick を 1 件だけ登録。JST の定期ジョブは `ops/job-schedules.tsv` の実行枠を tick が順に処理する。
- 通知: 期限や取込の失敗はメール（Gmail API または SendGrid）。会社の設定に応じて通知ジョブがチャットへも送る（[04 §8.1](04-integrations.md)）。LINE は使わない。

### 3.2 認証

Cloud Run の IAP（Identity-Aware Proxy）直接統合で Google アカウント（会社のアカウント）だけを通す。アプリは IAP の署名ヘッダー（`x-goog-iap-jwt-assertion`）を検証し、そのメールを actor として記録する（`apps/web/lib/actor.ts`）。ジョブ用サービスは IAP を通さず（IAP は呼び出し元の ID を置き換えるため）、Cloud Run の IAM で Scheduler のサービスアカウントだけを通す。自社運用は [38 §2](38-security.md) の Cloudflare Access を標準とし、トンネルで外向きに接続する。[27 §7.2](27-platform.md#72-機能の部品) の OpenID Connect・引き継ぎも選べる。検証したメールを actor にする。複数の利用者（管理者・経理・閲覧・従業員）が使う。IAP は入口でアカウントを確認し、アプリは DB の有効状態・役割・本人との紐づけで操作と閲覧範囲を制限する（`apps/web/lib/authz.ts` と `apps/web/proxy.ts`。[23](23-users-and-expenses.md)）。従業員は会社の Google アカウントで IAP を通る。会社のポリシーで 2 段階認証を必須にする。招待・退職・無効化の運用は [配備手順 §5](../ops/deploy.md) を参照。ホーム画面のアプリ（PWA）も同じ IAP を通る。manifest はクッキー付きで取り、iOS は Safari で開く（[10 §1.1](10-settings-and-setup.md)）。

画面のすべての応答に、埋め込みの制限・参照元の扱い・HTTPS の強制などの共通ヘッダーを `apps/web/next.config.ts` の 1 か所で付ける（値と理由は[決定](../decisions/2026-12-25-security-response-headers.md)）。

### 3.3 ドメイン

画面サービスに Cloud Run のドメインマッピングで会社のドメインのサブドメインを付ける（[決定](../decisions/2026-10-28-custom-domain-mapping.md)。証明書は Google 管理で自動更新、追加費用なし）。ドメインマッピングはプレビュー機能なので、止まったときは `run.app` の URL で使い続ける。ジョブ用サービスは `run.app` のまま（Scheduler は `run.app` の URL でしか内部の呼び出しにならない）。

### 3.4 環境の分離と通信の制限

本番と開発は別のネットワークに置き、間をつなぐ経路（VPN・ピアリング・共有 VPC）を作らない。通信は次の表の「許可」だけを使う（[決定](../decisions/2026-12-25-network-boundary.md)）。

| 送信元 → 宛先 | 扱い | 制限の方法 |
| --- | --- | --- |
| 利用者のブラウザ → 画面 | 許可 | HTTPS。入口まではどこからでも届き、IAP が許可したアカウント以外を**認証で断る** |
| Scheduler・Cloud Tasks → ジョブ | 許可 | 内部 ingress、Cloud Run の IAM、OIDC の検証 |
| 連携先のシステム → API（使う会社だけ） | 許可 | HTTPS。決めた操作だけを受け、連携先のキーを確かめられない要求を**認証で断る**（[27 §5](27-platform.md)） |
| インターネット・開発環境 → ジョブ | 不可 | 内部 ingress が**入口で断る**（正しい認証情報があっても届かない） |
| API → 証憑の保管先 | 許可 | 専用サービスアカウントで作成と読み取りだけ。削除・上書き・仮置きの権限は付けない |
| 画面・ジョブ・API・migrate → DB | 許可 | VPC の中だけ。コネクタ（IAM）と暗号化が必須。DB のロールは用途ごと |
| インターネット・開発環境 → DB | 不可 | 公開 IP がなく、**経路がない** |
| 本番 → 開発環境 | 不可 | 開発用の DB は端末の中（ループバック）だけで待ち受け、本番の設定に開発の宛先を入れない |
| 画面・ジョブ → 外部の API・メール | 許可 | HTTPS / SMTPS の送信だけ |

- 認証で断ることと、経路がないことを区別して扱う。IAP や IAM があることを、ネットワークを分けた根拠にしない。
- Cloud Run の受信には VPC のファイアウォールを掛けられない。画面は IAP、ジョブは内部 ingress と IAM で制限する。VPC のファイアウォールは VM への受信に使い、管理に要る経路だけを許可する。
- DB の管理作業は、管理者の認証を通すトンネルを使うときだけ開く。開いている間は、同じ端末で開発用のコマンドを動かさない。
- 開発用の設定（`.env`）に本番の接続先・秘密を入れない。本番のデータを端末で開くのは復元訓練（[手順](../ops/restore.md)）だけにする。
- `scripts/check-network.sh` で年 1 回と構成の変更後に確かめる（[手順](../ops/deploy.md#12-ネットワーク)）。

## 4. ジョブ

| ジョブ | 周期 | 内容 |
| --- | --- | --- |
| `tick` | 5 分ごと | `ops/job-schedules.tsv` の実行枠を確認して、該当ジョブを順番に処理。Cloud Scheduler に登録するのはこの 1 件だけ |
| `backup-export` | 毎日 03:00 JST | 全テーブルの JSON スナップショット・会計期間ごとの試算表・manifest（SHA-256）を GCS に書き、S7 の CSV / beancount を同じフォルダに足す。Cloud SQL の自動バックアップとは別 |
| `bank-sync`（v2） | 毎日 06:15 JST | 銀行 API の入出金明細を前回から 3 日重ねて取得（[19](19-bank-api.md)）。失敗は記録し、失効なら再接続を案内 |
| `calendar-notify` | 毎日 09:00 JST | 会計期間から `CalendarItem` を生成（冪等）し、7 日前・当日・超過の期限を 1 通のメールで知らせる |
| `evidence-staging` | 5 分ごと | 仮置きの写真の保管と削除、設定時のタイムスタンプの依頼（[13 §4.3](13-documents.md)） |
| `document-mail` / `evidence-mail` | 5 分ごと | 書類送付、設定時の証憑メール取込 |
| `invoice-pdfs` | 5 分ごと | 発行済みの書類のうち PDF の控えが未保存のものを証憑に保管する（[27 §4](27-platform.md)）。請求書の状態と違うカードの支払いページを、止める・戻す（[18 §22.4](18-invoicing.md)） |
| `integration-responses` | 毎日 04:00 JST | 外部連携の書き込みに返した応答のうち、30 日を過ぎた物の本文を消す（[27 §5.3](27-platform.md)） |
| `webhooks` | 5 分ごと | 変化の配信（[27 §6](27-platform.md)） |
| `niho-app-sync` | 毎日 06:00 JST | 直営拠点の会計記録と証憑を同期 |
| `notifications` | 5 分ごと | 利用者への通知 |
| `invoice-registry-verify`（v2） | 毎月 1 日 06:35 JST | 取引先の登録番号を国税庁 API で照合（照合設定時） |
| `stripe-sync` | 毎日 06:30 JST | 接続済み口座の balance transactions をカーソルから取得して明細化。失敗はメール |

定期ジョブは `/api/jobs/tick` から、個別ジョブ（`/api/jobs/<name>`）は Cloud Tasks・手動実行から動く。tick は Cloud Run のジョブ用サービスだけに置き、Cloud Run IAM と OIDC 検証を行う。JST の実行枠はジョブごとに DB へ記録し、同じ枠の重複呼び出しは実行しない。日次・月次ジョブは予定時刻を過ぎていれば次の tick で遅れを取り戻す。tick はジョブごとの失敗を記録して後続ジョブを続け、各ジョブの `job.finished` を残す（[決定](../decisions/2026-12-16-single-scheduler-tick.md)）。

## 5. 公開境界と秘密

| 公開リポ（niho-finance） | 非公開側 |
| --- | --- |
| コード、設計・運用の文書、架空データのシードとテスト | 会社の実データ（DB・GCS）、`niho-finance-core`（会社固有の設定ファイル、事務処理規程の実物、日次エクスポートの写し） |
| CSV 形式の定義（列名だけ） | 口座番号・支店名などの実値 |
| Stripe の同期ロジック | アカウント ID・キー（Secret Manager） |
| `.env.example` | `.env`（ローカル）、Cloud Run の env と Secret |

- 会社固有の値はすべて DB か Secret Manager に置き、コードに埋めない。設定画面から入力する。
- テストのフィクスチャは架空の会社・架空の口座。実データを混ぜない。
- Issue / PR も公開。金額・取引先・口座の実値を書かない。

`niho-finance-core` は当面ローカルフォルダ（iCloud / Drive に同期しない。Time Machine の対象にする）で始め、日次エクスポートの写しを自動で受け取る段階になったら非公開リポにする（git の履歴がそのまま改ざん検知になる）。

## 6. データ保護

| 項目 | 方法 |
| --- | --- |
| バックアップ | Cloud SQL 自動バックアップ（7 日）＋ PITR。加えて日次エクスポート（`backup-export`）を GCS（バージョニング・保持 10 年）に保存 |
| 復元訓練 | 年 1 回、local にエクスポートを読み込んで試算表が一致することを確認する（`npm run db:restore`。手順と記録は `docs/ops/restore.md`） |
| 資料 | 専用の GCS バケット。版管理・保持期間なし、soft delete 7 日。ローカルは `storage/library`。未登録のファイルを 1 日後に整理する（[40](40-library.md)） |
| 証憑 | GCS のバージョニング ON、削除保護（保持ポリシーは「ロックしない」で 7 年）。アプリからの削除は論理削除のみ。登録前の写真は仮置きにあり、取り消すと消える（[13 §4.2](13-documents.md)） |
| 改ざん検知 | 証憑は SHA-256、仕訳は監査ログ（追記のみ）。日次エクスポートの差分を非公開 git に積む |
| 秘密 | Secret Manager。Stripe は読み取り専用の制限付きキー（Balance transactions / Payouts / Charges / Invoices の read） |
| アクセス | IAP の許可メールだけ。管理画面の URL は非公開 |

## 7. CI と配備

- CI（GitHub Actions、公開リポ）: typecheck、lint、unit、`prisma validate`、ゴールデンテスト。秘密は使わない。
- 依存ライブラリは、`npm audit` と、Next.js の提供元の告知との照合で調べ、修正版より古ければ CI を落とす（[決定](../decisions/2027-01-02-next-advisories.md)）。
- 配備: v1 は Mac から `scripts/deploy.sh`（Cloud Build でイメージを作り、Cloud Run ジョブで `prisma migrate deploy`、`gcloud run deploy` で 2 サービス。手順は `docs/ops/deploy.md`）。公開リポの Actions に GCP の権限を持たせない。配備の記録は `docs/ops/deploy-log.md` ではなく Cloud Run のリビジョン履歴で足りる。
- migration は expand → contract（列の削除は配備の 1 つ後）。

## 8. コストの見積り

| 項目 | 月額（目安） |
| --- | --- |
| Cloud Run（min 0、少人数の利用） | 0〜100 円 |
| Cloud SQL（既存インスタンスに同居） | 追加 0 円（分離する場合は最小構成で 1,500 円前後） |
| GCS（証憑・バックアップ、数 GB） | 50 円未満 |
| Cloud Scheduler（tick 1 件） | 約 16 円 |
| 自動読み取り（`NIHO_FINANCE_AUTO_READ_BUDGET_CENTS=50`） | 最大約 81 円 |
| Cloud Tasks / Secret Manager / Cloud Build / Logging | 0 円 |
| Artifact Registry（直近 10 イメージ） | 10 円未満 |
| 合計 | 約 257 円以内（上限 300 円に対し約 43 円の余裕） |

自動読み取りの既定値 `0` は無効。50 セントの月間予算は読み取りの実費と処理中の予約額を DB で合算して超過を止める。円換算は 2026-12-16 の 1 USD ≒ 162 円で概算し、Cloud Scheduler の 3 件の無料枠は同一請求先の NIHO アプリが使用中として計算する（[Cloud Scheduler 料金](https://cloud.google.com/scheduler/pricing)、[USD/JPY 参考値](https://anystat.ai/live/currencies/jpy)）。Cloud Run は利用量で変わるため、100 円は少人数利用の見込みであり、超過時に処理を止める上限ではない。

## 9. 観測

- エラーは Cloud Logging の severity で拾い、週 1 のまとめをメール。アラートポリシーは「ジョブの失敗」と「5xx」の 2 つだけ。
- 画面の操作ログは監査ログで足りる。分析用のトラッキングは入れない。

## 10. 参考にした OSS と借りた設計

調査の全文は [`../research/oss.md`](../research/oss.md)。日本の小規模法人の要件（消費税・インボイス・電子帳簿保存法・法人の決算書）を標準で満たす成熟した OSS はなく、「依存先」ではなく「設計の参考」として 3 層に分けて借ります。ライセンスが AGPL / BSL / Elastic のものはコードを写しません。

| 層 | 参考元 | 借りるもの |
| --- | --- | --- |
| 台帳コア | pgledger（MIT）、TigerBeetle の設計文書（Apache-2.0）、Medici（MIT） | 不変の台帳、符号付き金額と前後残高、訂正は新しい取引で行う、取消 = 反対仕訳＋元への参照 |
| 会計アプリ | Bigcapital（AGPL・設計のみ）、ERPNext / Frappe Books（設計のみ）、Odoo の会計コア（LGPL・体系のみ） | 元文書 → 仕訳の転記（`sourceKind` / `sourceId`）、銀行明細の「未分類 → ルール → 突合 → 登録」の状態機械、段階的なロック（通常 / 期末、理由つきの例外）、期末の損益振替を仕訳として残す |
| 日本ローカライズ | freee の公開 API スキーマ（MIT）、Odoo `l10n_jp`（体系のみ）、個人事業主向けの TS 実装（tsumiki-kaikei は MIT、aoiko / domble は AGPL・設計のみ） | freee 風のデータモデル（取引・振替伝票の決算整理フラグ・口座明細・税区分・固定資産・レポート）、e-Tax 勘定科目コードを科目に持つ、税区分を「申告書の集計区分」としてマスタ化し税率・期間・経過措置を期間つきデータに分ける、DB のトリガーで確定後の UPDATE / DELETE を禁止、貸借一致を commit 時に検証、確定仕訳のハッシュ連鎖 |

本システムに取り込む具体策:

- `packages/db` の migration で、`journal_entry` / `journal_line` の `posted` 行への UPDATE / DELETE を禁止するトリガーと、貸借一致を deferred constraint（commit 時）で検証する関数を持つ。アプリのバグでも帳簿が壊れない。
- 確定仕訳に前の仕訳のハッシュを含めたハッシュ（`entryHash`）を持ち、日次エクスポートで連鎖を検証する（電子帳簿保存法の訂正削除履歴の補強。v2 で可）。
- 税区分は「申告書の集計区分」（課税売上 10% / 軽減 8% / 飲食料品 1% / 非課税 / 不課税 / 輸出 / 課税仕入 10% / 8% / 1% / インボイスなし / 対象外 / 簡易課税の事業区分）を固定コードにし、税率・控除割合・適用期間は `TaxRateRule` として別表で持つ。
- 勘定科目に e-Tax の勘定科目コードを持ち、財務諸表 CSV（HOT010）へ直結する。
- beancount の `balance` アサーション相当として、口座の残高（明細の `balanceAfter`・Stripe の残高・現金の実査）と帳簿残高の一致を月次の締めで検証する。

## 利用者への通知（#225）

利用者宛ての通知はトランザクション内で Notification に追加し、ジョブ `notifications` が同じ宛先・種類をまとめて送る。送信結果は監査ログに記録する。通知本文は件数と本人の画面へのリンクを含める。
