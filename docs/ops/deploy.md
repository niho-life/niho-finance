# 配備（S8）

NIHO Office を GCP に配備し、毎月使える状態に保つ手順です。設計は [06 技術構成](../design/06-architecture.md) §3〜§9、決定は [D7](../decisions/2026-10-28-gcp-shared-project.md)（既存の本番プロジェクトに同居）と [ジョブ用サービスの分離](../decisions/2026-10-28-jobs-service-without-iap.md)。

このリポジトリは公開なので、プロジェクト ID・プロジェクト番号・URL・バケット名・許可するメールアドレスは書きません。それらは手元の `scripts/deploy.env`（`.gitignore` 済み。雛形は [`scripts/deploy.env.example`](../../scripts/deploy.env.example)）に置き、スクリプトが読みます。

## 1. 構成

| 資源 | 名前（既定） | 内容 |
| --- | --- | --- |
| Cloud Run サービス | `niho-finance` | 画面。IAP で許可した Google アカウントだけが通る。min 0 / max 1、同時実行 1 ユーザー想定、`NIHO_FINANCE_SERVICE=web` |
| Cloud Run サービス | `niho-finance-jobs` | ジョブ（`/api/jobs/<name>`）。同じイメージ。IAP なし・未認証の呼び出し不可。`roles/run.invoker` は Scheduler 用のサービスアカウントだけ。`NIHO_FINANCE_SERVICE=jobs` |
| Cloud Run サービス（使う会社だけ） | `niho-finance-api` | 自社の他のシステムから呼ぶ API（[§11](#11-api)）。同じイメージで起動の命令だけが違う。未認証の呼び出しを受け、連携先のキーで断る |
| Cloud Run ジョブ | `niho-finance-migrate` | `prisma migrate deploy` と権限の付与（`scripts/db/grants.sql`）。配備のたびに新しいイメージで 1 回実行する |
| Cloud SQL | 既存インスタンス（PostgreSQL 15）に データベース `niho_finance` | 専用ロール 2 つ: `niho_finance_migrate`（テーブルの所有者。migration だけが使う）と `niho_finance_app`（アプリ。`audit_log` と `journal_line` の UPDATE / DELETE / TRUNCATE を持たない） |
| GCS | 証憑バケット | オブジェクトのバージョニング ON、保持ポリシー 7 年（ロックしない）、公開アクセス禁止、均一なバケットレベルのアクセス。アプリのサービスアカウントは作成と閲覧だけ（削除・上書き不可）。CORS は画面の origin（`run.app` と `APP_URL`）からの `PUT`（ブラウザが署名付き URL へ直接送る。13 §6） |
| GCS | 仮置きバケット | 登録前の写真だけ（[13 §4.2](../design/13-documents.md)）。保持ポリシー・バージョニング・ソフトデリートなし、公開アクセス禁止。アプリのサービスアカウントは作成・閲覧・削除。CORS は証憑バケットと同じ origin からの `PUT`（ヘッダー `x-goog-if-generation-match` を足す） |
| GCS | バックアップバケット | 日次エクスポート。保持ポリシー 10 年（ロックしない）、公開アクセス禁止 |
| Secret Manager | `niho-finance-database-url`、`niho-finance-migrate-database-url`、`niho-finance-mail-password` | 鍵の発行と更新は [secrets.md](secrets.md) |
| Cloud Scheduler | 定期実行の一覧は [§6](#6-ジョブ) | ジョブ用サービスへ OIDC で POST。audience はジョブ用サービスの URL。再試行なし |
| サービスアカウント | `niho-finance-runner` | 2 つのサービスとジョブの実行 ID。Secret の読み取り、Cloud SQL クライアント、バケットの読み書き |
| サービスアカウント | `niho-finance-scheduler` | Scheduler が OIDC トークンを作る ID。`niho-finance-jobs` の `roles/run.invoker` だけ |
| Artifact Registry | `niho-finance`（Docker） | 配備イメージ。直近 5 個だけ残す |
| Cloud Build | — | `cloudbuild.yaml` で `runtime`（画面・ジョブ）と `migrate` の 2 イメージを 1 回のビルドで作る |
| Cloud Tasks | `niho-finance-manual` | ジョブの手動実行（`scripts/run-job.sh`）。再試行なし・同時 1 |
| Cloud Monitoring | アラート 2 つ | 「ジョブの失敗」（ジョブ用サービスのログ `event=job.finished ok=false`）と「5xx」（画面サービスの 5xx）。通知先はメール |

```
ブラウザ ──IAP──▶ Cloud Run niho-finance ──┐
                                            ├─ Cloud SQL (niho_finance) ── Secret Manager
Cloud Scheduler ──OIDC──▶ Cloud Run niho-finance-jobs ─┤
                                            └─ GCS（証憑 / バックアップ）──▶ 手元の niho-finance-core（rsync）
```

### 1.1 画面とジョブを分けた理由

Cloud Run の IAP は呼び出し元の ID を IAP のものに置き換えるため、Scheduler の OIDC トークンをアプリで検証できません（IAP を通す場合、サービスアカウントの認証には IAP 側の OAuth クライアントの許可が別に要ります）。画面は IAP、ジョブは Cloud Run の IAM（`run.invoker`）＋アプリの OIDC 検証という、どちらも標準の経路に分けます。イメージ・DB・Secret は共有し、どちらも min 0 なので固定費は増えません。

### 1.2 ネットワーク

Cloud SQL は private IP のみなので、サービスとジョブは Direct VPC egress（`default` ネットワーク・`private-ranges-only`）で VPC に出て、Cloud SQL コネクタ（Unix ソケット `/cloudsql/<接続名>`）で接続します。インターネット（Stripe・SMTP・Google API）は Cloud Run から直接出るので Cloud NAT は使いません。`DATABASE_URL` は `postgresql://<role>:<password>@localhost/niho_finance?host=/cloudsql/<接続名>` の形です。

許可する通信と断る通信の一覧は [06 §3.4](../design/06-architecture.md#34-環境の分離と通信の制限) です。年 1 回と、ネットワーク・IAM・Cloud Run の構成を変えた後に確かめます。

```sh
scripts/check-network.sh   # 読み取りだけ。約 10 秒。項目ごとに ok / NG を出し、値は出さない
```

- 設定（IAP・ingress・呼び出せるアカウント・DB の公開 IP と暗号化とコネクタ・VPC の接続先・ファイアウォール・他プロジェクトの権限）と、この端末からの到達（画面は認証で断る、ジョブは入口で断る、DB は経路なし）を見ます。設定を 1 つでも読めなければ、判定せずに止まります。
- 許可している側は、ブラウザで `/api/health`（`db: true`、`iap: "verified"`）を開き、直近の tick の `job.finished` が `ok=true` であることで確かめます。
- 結果・実際の値・NG の内容は非公開の証跡に置き、このリポジトリ・Issue・PR には書きません。
- 項目を足す・個別に見るときの読み取りコマンド（`source scripts/lib.sh && load_deploy_env` の後、bash で実行）:

```sh
gcp run services describe "$JOBS_SERVICE" --region "$GCP_REGION" --format='yaml(metadata.annotations)'
gcp sql instances describe "$CLOUDSQL_INSTANCE" --format='yaml(settings.ipConfiguration,settings.connectorEnforcement)'
gcp compute networks describe "$VPC_NETWORK" --format='yaml(peerings)'
gcp compute firewall-rules list --format='table(name,direction,disabled,sourceRanges.list(),targetTags.list(),allowed[].map().firewall_rule().list())'
gcp projects get-iam-policy "$GCP_PROJECT" --format='table(bindings.role,bindings.members)' --flatten='bindings[].members'
```

## 2. 環境変数

| 変数 | 画面 | ジョブ | 内容 |
| --- | --- | --- | --- |
| `NIHO_FINANCE_ENV` | `prod` | `prod` | 環境名。`prod` では IAP の検証を必須にする |
| `NIHO_FINANCE_SERVICE` | `web` | `jobs` | `jobs` のときだけ `/api/jobs/*` が動く（画面側では 404） |
| `NIHO_FINANCE_IAP_AUDIENCE` | `/projects/<番号>/locations/<リージョン>/services/niho-finance` | — | IAP の署名ヘッダー（`x-goog-iap-jwt-assertion`）の audience。`scripts/deploy.sh` が組み立てる |
| `DATABASE_URL` | Secret | Secret | `niho_finance_app` ロール |
| `NIHO_FINANCE_MAIL` | `smtp` | `smtp` | `log`（ローカル。送らずにログに出す）/ `smtp` |
| `NIHO_FINANCE_MAIL_FROM` / `_TO` | ○ | ○ | 送信元と通知の宛先（カンマ区切り） |
| `NIHO_FINANCE_SMTP_HOST` / `_PORT` / `_USER` | ○ | ○ | 既定 `smtp.gmail.com` / `465` |
| `NIHO_FINANCE_SMTP_PASSWORD` | Secret | Secret | アプリパスワード |
| `NIHO_FINANCE_BACKUP_BUCKET` | ○ | ○ | 日次エクスポートと受け渡しパッケージ（`packages/`）の書き先（ローカルは `NIHO_FINANCE_BACKUP_DIR`）。画面は受け渡しパッケージの署名付き URL を作るのに読む |
| `NIHO_FINANCE_DOCUMENTS_BUCKET` | ○ | ○ | 証憑（S6 #7 が使う） |
| `NIHO_FINANCE_EVIDENCE_STAGING_BUCKET` | ○ | ○ | 登録前の写真の仮置き（`deploy.env` の `EVIDENCE_STAGING_BUCKET`）。空なら仮置きを使わない |
| `NIHO_FINANCE_APP_URL` | ○ | ○ | メールに載せる画面の URL |
| `NIHO_FINANCE_TIMESTAMP_ADDRESS` / `_FROM` / `_MONTHLY_LIMIT` | ○ | ○ | タイムスタンプの送信先、対象にする写真の開始日、月の件数の上限（既定 5）。最初の 2 つがそろうとオン（13 §4.3。[設定の手順](documents-operations.md)） |
| `NIHO_FINANCE_GIT_SHA` | ○ | ○ | 配備したコミット（バックアップの manifest とヘルスチェックに載る） |
| `NIHO_FINANCE_JOB_AUDIENCE` / `_SERVICE_ACCOUNT` | — | ○ | Scheduler の OIDC トークンの `aud`（ジョブ用サービスの URL）と、そのサービスアカウントのメール（12 §5。`scripts/deploy.sh` が入れる） |
| `NIHO_FINANCE_JOB_TOKEN` | — | ローカルだけ | 手元でジョブを `curl` するときの Bearer（Cloud Scheduler の設定がある本番では無視） |
| `NIHO_FINANCE_TASKS_QUEUE` | `projects/<プロジェクト>/locations/<リージョン>/queues/niho-finance-manual` | — | 画面がジョブを積む Cloud Tasks のキュー（受け渡しパッケージ、14 §16.4）。ないとき: ローカルは画面がその場でジョブを動かし、本番は証憑のファイルを外して書き出す |
| `NIHO_FINANCE_JOB_URL` | ジョブ用サービスの URL | — | タスクの宛先（`/api/jobs/handover-package`）と OIDC の audience |
| `NIHO_FINANCE_JOB_SERVICE_ACCOUNT`（画面） | Scheduler のサービスアカウント | — | タスクに付ける OIDC トークンのサービスアカウント（ジョブ側の `NIHO_FINANCE_JOB_SERVICE_ACCOUNT` と同じ値）。3 つとも `scripts/deploy.sh` が入れる |
| `NIHO_FINANCE_STRIPE_KEY_<NAME>` | Secret | Secret | Stripe の制限付きキー。Secret `niho-finance-stripe-key-<name>` に版があれば `scripts/deploy.sh` が結ぶ（[secrets.md](secrets.md)） |

請求書のカード決済を使う口座では、同じ Stripe アカウントに制限付きキーを 2 本用意します。明細用は Balance transactions・Charges・Refunds・Disputes の読み取り、カード決済用は Payment Links の書き込みを許可します。既存の明細用の鍵がある場合はその名前を使います。

1. 明細用は `scripts/set-stripe-key.sh NIHO_FINANCE_STRIPE_KEY_PLATFORM`、カード決済用は `scripts/set-stripe-key.sh NIHO_FINANCE_STRIPE_KEY_PAYMENT` をそれぞれ実行し、端末の非表示入力で対応する鍵を入れます。スクリプトはどちらも同じ形式の制限付きキーとして登録し、再配備します。
2. 取込の設定で同じ口座に「鍵の名前」と「カード決済の鍵の名前」を登録し、明細を同期します。請求の設定でカード決済が使える状態を確認します。

## 3. 初回だけ（資源の作成）

`scripts/gcp-bootstrap.sh` が冪等に作ります（あるものは飛ばす）。実行前に `scripts/deploy.env` を書き、Secret の値は実行中に標準入力で渡します（ファイルに残さない）。

1. API の有効化（run・sqladmin・secretmanager・cloudscheduler・iap・artifactregistry・cloudbuild・monitoring・logging）
2. サービスアカウント 2 つと権限
3. Cloud SQL: データベース `niho_finance`、ロール 2 つ（パスワードは生成して Secret へ）
4. Artifact Registry と GCS バケット 3 つ。Cloud Build は既定でプロジェクトの compute サービスアカウントで動くので、ソースの tarball を置く `<project>_cloudbuild` バケットの読み取り（`roles/storage.objectViewer`）を付ける
5. Secret 3 つ。DB の 2 つは生成した値が入る。SMTP のアプリパスワードは端末があれば入力を求め、なければ仮の値（`placeholder`）を 1 版入れて配備を通す。本物は発行した人が [secrets.md §2](secrets.md) の手順で足す（それまでメールは失敗し、`calendar-notify` が失敗として記録される）
6. 最初のビルドと配備（`scripts/deploy.sh`）。migrate ジョブが `prisma migrate deploy` と `grants.sql` を流す
7. IAP: IAP のサービスエージェントに `run.invoker`、画面サービスで IAP を有効化、許可するアカウントに `roles/iap.httpsResourceAccessor`
8. Cloud Scheduler の定期ジョブ（ジョブ用サービスの URL が決まってから）
9. 監視: 通知チャネル（メール）とアラート 2 つ

### 3.1 仮置きバケットを後から足す

アプリの配備より先に行います。順番を守れば、途中の状態でも証憑は今までどおり保管用に入ります。

1. `scripts/deploy.env` に `EVIDENCE_STAGING_BUCKET` を書く。
2. `scripts/gcp-bootstrap.sh staging` でバケット・権限・CORS を作る（このバケット以外は変えない）。
3. `scripts/deploy.sh` で配備する。環境変数が画面とジョブの両方に入り、仮置きが始まる。

やめるときは、仮置きの写真がなくなってから変数を空にします（`document.staging` が空でない行が 0 件）。

## 4. 毎回の配備

```sh
scripts/deploy.sh            # 現在の HEAD を配備する（clean な worktree で、origin/main に入ったコミットだけ）
scripts/deploy.sh --no-build # いま動いているイメージのまま配備し直す（Secret の新しい版を読ませる）
```

1. `gcloud builds submit --config cloudbuild.yaml`（イメージのタグは git の SHA）
2. `niho-finance-migrate` を新しいイメージで実行し、終わるまで待つ（失敗したら配備を止める）
3. `niho-finance` と `niho-finance-jobs` を新しいイメージで配備（env と Secret も毎回渡す）。`API_SERVICE` があれば API も
4. Cloud Scheduler で必要なジョブがすべて有効であることを確認する
5. ブラウザで画面の `/api/health` を開き、`db: true` と `iap: "verified"`（IAP の署名を検証できた = 書き込みが通る）と `gitSha` を確かめる

ジョブが未作成または停止中の場合、配備は手順 4 で終了します。初回配備で Cloud Run が起動した後は `scripts/gcp-bootstrap.sh access` で作成します。既存環境でジョブを追加・再開するときは `scripts/gcp-bootstrap.sh scheduler` を実行し、`scripts/deploy.sh --no-build` で確認できます。

会社専用の部分を配備する場合は `apps/web/own/` をビルド元に置き、先に `scripts/gcp-bootstrap.sh resources` で専用の秘密を用意します。移行ロールにはロールの作成、DB と public の権限の変更、own の作成が必要です。DB の所有者が別の場合は、所有者が先に PUBLIC の public 利用権と DB の CREATE・TEMPORARY を取り消し、移行ロールと本体のアプリに必要な権限を明示しておきます。移行ジョブは番号を検査し、本体の移行と権限付与の後に専用の移行を行います。

Cloud Build のソースアーカイブはファイル権限を保持するため、migrate イメージは実行ユーザー `node` が `/app/scripts/db` を読めるよう Dockerfile で権限を正規化し、`migrate.sh` と `grants.sql` の読取可否を build 時に確認する。

配備の記録は Cloud Run のリビジョン履歴で足ります（06 §7）。migration は expand → contract（列の削除は配備の 1 つ後）。

## 5. 認証と actor

自社運用の画面は [ログインの設定](../integration/sign-in.md) を参照。IAP の設定を外して OpenID Connect・引き継ぎを選ぶ。空の DB では最初の管理者を指定する。控えにログイン中の情報は含めない。復元後は再ログインが必要。

- 画面: IAP が通した要求には `x-goog-iap-jwt-assertion` が付く。`apps/web/lib/actor.ts` が IAP の公開鍵（ES256）・発行者・audience を検証し、`email` を Server Action の actor（監査ログ）にする。`NIHO_FINANCE_ENV=prod` でヘッダーがない・検証に失敗したときは書き込みを拒む。ローカルは `NIHO_FINANCE_ACTOR`（既定 `owner@example.com` = seed の管理者。v3 からは利用者に登録したメールでないと画面が開かない）。
- ジョブ: Cloud Run の IAM が Scheduler のサービスアカウント以外を弾き、アプリでも `runJob`（`apps/web/lib/jobs/run.ts`）が S4 の `verifyJobRequest`（`apps/web/lib/jobs/auth.ts`。Google の署名・`aud`・サービスアカウント）で確かめる。`NIHO_FINANCE_SERVICE=jobs` 以外では 404。ジョブの書き込みの actor は `system`（stripe-sync はサービスアカウントのメール）。
- 手元でジョブを動かす: `.env` に `NIHO_FINANCE_SERVICE=jobs` と `NIHO_FINANCE_JOB_TOKEN=<任意の文字列>` を置いて dev を起動し、`curl -X POST -H "Authorization: Bearer <その文字列>" localhost:3000/api/jobs/backup`。
- 許可するアカウントを足す・外す（将来の 2 人目など）: `scripts/deploy.env` の `IAP_MEMBERS` に `user:<email>` をカンマ区切りで足して `scripts/gcp-bootstrap.sh access` を流す（既存の許可はそのまま、足した人だけ増える）。外すときは `gcloud beta iap web remove-iam-policy-binding --resource-type=cloud-run --service=niho-finance --region=<リージョン> --member=user:<email> --role=roles/iap.httpsResourceAccessor`。いまの許可一覧は `gcloud beta iap web get-iam-policy --resource-type=cloud-run --service=niho-finance --region=<リージョン>`。
- 役割（v3、[23](../design/23-users-and-expenses.md)）: IAP は「誰が画面に届くか」、アプリの 設定 › 利用者 は「何ができるか」（管理者 / 経理 / 閲覧）を決める。IAP には Google Workspace のアクセス用グループ（`group:<会社のグループ>`）を登録し、利用者の追加・退職では Workspace 管理者がグループのメンバーを更新する。初回だけ `IAP_MEMBERS` をグループ主体にして `scripts/gcp-bootstrap.sh access` を実行する。アプリから IAP やグループの IAM 設定は変更しない。グループ運用へ移行するまでは、(1) 設定 › 利用者でメールと役割を追加 → (2) 上の手順で `IAP_MEMBERS` に個人を足して `scripts/gcp-bootstrap.sh access` を実行する。外すときは (1) 設定 › 利用者で無効にする（次の要求から使えない）→ (2) IAP の許可またはグループ所属を外す。IAP だけ足して利用者に足さないと「このアカウントは利用者に登録されていません」の画面になる。
- 従業員は会社の Google アカウントを使います。Google Workspace の適用先に 2 段階認証の強制ポリシーを設定し、招待前に登録を確認します。従業員の登録と台帳の紐づけは入社依頼（J1）で行います。IAP アクセス用グループを設定済みなら管理者がそのグループに追加し、未設定なら `IAP_MEMBERS` を更新して IAP に個人を許可します。
- 退職日を過ぎた従業員には最後の給与資料だけを公開します。書類の受渡しが済んだら「設定 › 利用者」で無効にし、IAP の許可を外します。
- 最初の管理者: v3 を配備した直後は `app_user` が空で、最初に書き込んだ人（いまの許可リストは代表 1 人）が管理者として登録される（監査ログ `user.create`）。配備したら代表が先に 設定 › 利用者 を開き「管理者として登録」を押す（ほかの保存でも同じく登録される）。監査ログには従来どおり IAP のメールが actor として残る。

## 6. ジョブ

Cloud Scheduler は `/api/jobs/tick` に 5 分ごとに POST する 1 件だけです。tick は `ops/job-schedules.tsv` の JST cron を読み、該当するジョブを順番に実行します。

| ジョブ | エンドポイント | 周期（JST）・起動条件 | 内容 | 失敗のとき |
| --- | --- | --- | --- | --- |
| `niho-finance-tick` | `/api/jobs/tick` | 5 分ごと | TSV の実行枠を確認し、該当ジョブを順に実行 | 子ジョブごとに `job.finished ok=false` を記録して次へ進む |
| `backup-export` | `/api/jobs/backup` | 毎日 03:00 | DB の同じ時点から、復元用 JSON・会計期間ごとの試算表・帳簿の書き出し・manifest をバックアップバケットに保存 | `job.finished ok=false` |
| `bank-sync` | `/api/jobs/bank-sync` | 毎日 06:15 | 接続した銀行口座の明細を同期 | `job.finished ok=false` と口座ごとの結果 |
| `calendar-notify` | `/api/jobs/calendar` | 毎日 09:00 | 会計期間から期限を生成し、7 日前・当日・超過の期限をメール | `job.finished ok=false` |
| `document-mail` | `/api/jobs/document-mail` | 5 分ごと | 期限に達した書類の送付予約を処理 | 失敗した予約は要対応に表示。処理全体は `job.finished ok=false` |
| `evidence-staging` | `/api/jobs/evidence-staging` | 5 分ごと | 使った写真を仮置きから保管へ写し、取り消した写真を仮置きから消す（13 §4.2）。タイムスタンプがオンなら、保管した写真を依頼する（§4.3） | 残った分は次の回でやり直す。`job.finished ok=false` |
| `evidence-mail` | `/api/jobs/evidence-mail` | 5 分ごと（`EVIDENCE_MAIL_URL` を設定した環境） | メールで受信した証憑を取り込む | 個別の失敗は実行結果に記録。処理全体は `job.finished ok=false` |
| `invoice-pdfs` | `/api/jobs/invoice-pdfs` | 5 分ごと | 請求を使う会社で、発行済みの書類の PDF を証憑に保存する。請求書の状態と違うカードの支払いページを、止める・戻す | 次の回で再試行。レポートは `job.finished ok=false` |
| `integration-responses` | `/api/jobs/integration-responses` | 毎日 04:00 | 外部連携の書き込みに返した応答のうち、30 日を過ぎた物の本文を消す（27 §5.3）。要求の行は残す | `job.finished ok=false` |
| `webhooks` | `/api/jobs/webhooks` | 5 分ごと | 変化の配信（27 §6） | `job.finished ok=false` |
| `niho-app-sync` | `/api/jobs/niho-app-sync` | 毎日 06:00 | 接続した直営拠点の会計記録と証憑を同期（12 §9） | `job.finished ok=false` と取込履歴 |
| `notifications` | `/api/jobs/notifications` | 5 分ごと | 未送信の利用者通知を宛先・種類ごとにまとめてメールする（23 §9） | 送付結果を通知に保存。処理全体は `job.finished ok=false` |
| `registry-check` | `/api/jobs/registry-check` | 毎月 1 日 06:35（照合設定時） | 取引先のインボイス登録番号を再照合 | `job.finished ok=false` |
| `stripe-sync` | `/api/jobs/stripe-sync` | 毎日 06:30 | 接続済み Stripe 口座の balance transactions を明細化（12 §4） | `job.finished ok=false` と取込履歴 |
| `handover-package` | `/api/jobs/handover-package` | 作成依頼ごと（Cloud Tasks） | 20 MB を超える受け渡しパッケージを作り、バックアップバケットの `packages/` に保存 | 監査ログに `failed` を記録して HTTP 500 |
| `read-document` | `/api/jobs/read-document` | 自動読み取りの依頼ごと（Cloud Tasks） | 証憑から日付・金額などの候補を読み取る | 読み取りの仕組みの失敗は `job.finished ok=false`。証憑が原因の失敗は `document.read_failed` だけ |
| `mail-check` | `/api/jobs/mail-check` | 手動 | SMTP の「送信の確認」を 1 通送る | HTTP 500 |

- `ops/job-schedules.tsv` が各ジョブの cron と旧 Scheduler 名を持ちます。`gcp-bootstrap.sh scheduler` は tick を作成・更新し、個別の定期ジョブを停止してから削除します。`deploy.sh` は tick 1 件が有効で旧ジョブが残っていないことを確認します。
- tick は各ジョブの実行枠を DB に記録し、同じ 5 分枠・日次枠を重複して実行しません。日次ジョブは予定時刻を過ぎていればその日の次の tick で 1 回実行します。1 件が失敗しても後続は実行されます。`job.finished` は実行したジョブごとに残ります。
- tick と各ジョブは Cloud Run IAM と `verifyJobRequest` で認証します。Scheduler の再試行はありません（`--max-retry-attempts=0`）。個別の `/api/jobs/<name>` は手動・Cloud Tasks 用に残します。
- 受け渡しパッケージのタスクは画面のサービス（実行用のサービスアカウント `niho-finance-runner`）がキューに積む。そのために `scripts/gcp-bootstrap.sh access` がキューへの `roles/cloudtasks.enqueuer` と、Scheduler のサービスアカウントへの `roles/iam.serviceAccountUser`（タスクに OIDC を付ける actAs）を付ける。ダウンロードは画面が `packages/` の V4 署名付き URL（10 分）を作って 302 で渡す（署名は既存の `roles/iam.serviceAccountTokenCreator`、読み取りは既存の `roles/storage.objectViewer`）。費用はタスク数件で 0 円。
- 手で動かす: `scripts/run-job.sh mail-check|backup|calendar|stripe-sync|niho-app-sync`。Cloud Tasks のキュー（`niho-finance-manual`、再試行なし）から個別 route を Scheduler と同じサービスアカウントの OIDC で呼び、`job.finished` のログを待って結果を出します。tick の疎通確認は `gcloud scheduler jobs run niho-finance-tick --location <リージョン>` を使います。

NIHO アプリ連携は、非公開の配備設定に `NIHO_FINANCE_NIHO_APP_API_ORIGIN` と `NIHO_FINANCE_NIHO_APP_AUDIENCE` を入れ、連携元で実行サービスアカウントを許可してから口座を接続する。画面からの手動同期とジョブには同じ実行サービスアカウントを使う。

## 7. バックアップと復元

- Cloud SQL の自動バックアップ（7 日）と PITR は既存インスタンスの設定のまま `niho_finance` にも効く。
- 日次エクスポートはバックアップバケットに 10 年残る。非公開側（`niho-finance-core`。当面ローカルフォルダ）へ写す: `gcloud storage rsync -r gs://<バックアップバケット>/exports <niho-finance-core>/exports`。
- 復元の手順と訓練の記録は [restore.md](restore.md)。

## 8. 監視

| アラート | 条件 | 通知 |
| --- | --- | --- |
| ジョブの失敗 | `niho-finance-jobs` のログに `jsonPayload.event="job.finished" AND jsonPayload.ok=false` | メール |
| 5xx | `niho-finance` の `request_count`（`response_code_class=5xx`）が 5 分で 1 件以上 | メール |

起動直後の遅さ（#82）は、ログの `jsonPayload.event="startup.request"` で見る。起動直後の 3 件の要求の、起動からの経過 `arrivedMs`・IAP の検証 `iapMs`・利用者の照会 `accessMs`・proxy 全体 `proxyMs` が出る。「Starting new instance」と「Ready」の行、Cloud Run の要求のログの `latency` と時刻を並べると、起動・準備・proxy・描画のそれぞれにかかった分が分かる。

## 9. コスト（月額の見込み）

| 項目 | 見込み |
| --- | --- |
| Cloud Run ×2（min 0、少人数の利用）と migrate ジョブ | 0〜100 円 |
| Cloud SQL（既存インスタンスに同居） | 0 円 |
| GCS（証憑・バックアップ） | 50 円未満 |
| Cloud Scheduler 1 件（同一請求先の無料枠 3 件は NIHO アプリで使用） | 約 16 円 |
| 自動読み取り（`NIHO_FINANCE_AUTO_READ_BUDGET_CENTS=50`） | 最大約 81 円（既定の `0` は無効） |
| Cloud Tasks（手動実行。月 100 万回まで無料） | 0 円 |
| Secret Manager（有効なバージョン 6 つまで無料） | 0 円 |
| Artifact Registry（直近 10 イメージ） | 10 円未満 |
| Cloud Build（1 日 120 分まで無料） | 0 円 |
| 合計 | 約 257 円以内（オーナーの上限 300 円まで約 43 円の余裕） |

換算は 2026-12-16 の 1 USD ≒ 162 円です。Scheduler は [Cloud Scheduler 料金](https://cloud.google.com/scheduler/pricing)の 1 件あたり月 $0.10 から計算しています。自動読み取りは費用の累計と予約額が設定予算を超えないよう DB で制限します。Cloud Run の 100 円は少人数の利用見込みで、利用量に対する強制上限ではありません（[USD/JPY 参考値](https://anystat.ai/live/currencies/jpy)）。

請求の確かめ方: ラベルを付けられる資源（Cloud Run のサービスとジョブ・GCS・Artifact Registry・Secret Manager）はすべて `app=niho-finance` を持つので、Cloud Billing のレポートでラベルに絞ると NIHO アプリと分けて見られる。Cloud Scheduler はラベルを持てないので SKU（ジョブ数）で見る。Cloud SQL は共有インスタンスなので分けられない（追加の固定費はない）。

## 10. 独自ドメイン

画面サービスに Cloud Run のドメインマッピング（証明書は Google 管理、追加費用なし。プレビュー機能だが同じプロジェクトの NIHO アプリでも使っている）で会社のドメインのサブドメインを付ける。ジョブ用サービスは `run.app` のまま（Scheduler は `run.app` の URL にしか内部扱いで届かない）。

1. ドメインの所有確認（Search Console）が gcloud のアカウントで済んでいること: `gcloud domains list-user-verified`
2. `gcloud beta run domain-mappings create --service niho-finance --domain <host> --region <リージョン>`
3. `gcloud beta run domain-mappings describe --domain <host> --region <リージョン>` の `resourceRecords` を DNS に登録する（CNAME。Cloudflare なら「DNS のみ」で、プロキシを通さない）
4. 証明書が出るまで待つ（数分〜1 時間）。`scripts/deploy.env` の `APP_URL` にその URL を書き、`scripts/deploy.sh --no-build` でメールに載る URL を、`scripts/gcp-bootstrap.sh access` で証憑バケットの CORS を更新する

IAP はサービスに掛かっているので、独自ドメイン経由でも `run.app` 経由でも同じ許可リストで通る。

アドレスを変えるときは、上の 1〜4 を新しいアドレスで行ってから、前のアドレスを転送する。

1. 新しいアドレスで画面が開き、サインインできることを確かめる。
2. 前のアドレスへの要求を、パスとクエリを保って新しいアドレスへ 302 で転送する。Cloudflare なら、前のアドレスの CNAME を「プロキシ済み」にし、Redirect Rules に 1 件足す。前のドメインマッピングは、戻せるように残す。
3. 外のサービスに登録したアドレス（銀行 API のリダイレクト URI、OpenID Connect の戻り先、外部連携の送信元）を新しいアドレスに直す。
4. 利用者に、サインインのし直しと、ホーム画面のアプリの追加し直しを伝える。

戻すときは、転送の規則を止めて CNAME を「DNS のみ」にし、`APP_URL` を前のアドレスにして `scripts/deploy.sh --no-build` と `scripts/gcp-bootstrap.sh access` を実行する。

### 証憑の自動読み取り

有効にするには、Cloud Run の実行アカウントからアクセスできる既存の Reader 用 Secret Manager のシークレット名を `READER_API_SECRET` に指定します。`NIHO_FINANCE_AUTO_READ_BUDGET_CENTS=100` は月 $1 の例です。既定の `0` では自動読み取りは無効です。原本保存後のタスクは既存の内部ジョブサービスで実行し、使用量は証憑の受信箱で確認できます。鍵や書類を公開リポジトリに記録しません。

読み取りに失敗すると、ログに `jsonPayload.event="document.read_failed"` が残ります。`code` と `httpStatus` で原因を分けます（[20 §5.3](../design/20-reader-and-registry.md)）。

| `code` | 見るところ |
| --- | --- |
| `api` | `httpStatus` が 400 なら要求の形（JSON Schema の上限など）、401・403 なら鍵、429・529 なら混雑や利用上限、null なら接続の失敗か時間切れ |
| `invalid_output` | 応答が決まった形に合わない。モデルや指示を変えた直後なら戻す |
| `not_configured` | ジョブのサービスに鍵か予算の設定がない |
| `unsupported_mime` / `too_large` / `refusal` / `truncated` | 証憑が原因。画面の理由に従って撮り直すか、手で入れる |

直した後は、失敗した証憑の詳細で「読み取り直す」（メールは「メールを読み取り直す」）を押します。

### 証憑メールの受信

`ops/evidence-mail/wrangler.example.toml` をひな形に、受信用サブドメインの Email Routing と R2 の非公開バケットを使います。通常ドメインの MX は変更しません。Worker に `MANUAL_ADDRESS`（証憑で表示する宛先）、`MANUAL_SENDERS`（確認済み転送元をカンマ区切り）、`FORWARD_ADDRESS`（Gmail フィルタ専用の推測困難な別宛先）、`FORWARDER`（Gmail 自動転送元のアドレス）、`INGEST_TOKEN`（32文字以上のランダムなトークン）を設定し、二つの宛先を同じ Worker に結びます。受入確認で Gmail の転送エンベロープの形式と Cloudflare の DMARC 結果を確かめます。

Cloud Run 側は `EVIDENCE_MAIL_ADDRESS`、`EVIDENCE_MAIL_URL`、`EVIDENCE_MAIL_TOKEN_SECRET` を deploy.env に設定します。Cloud Run ジョブだけに Worker と同じトークンを Secret Manager から渡し、アプリ側の OIDC と内部 ingress を維持します。tick は `EVIDENCE_MAIL_URL` がある場合だけ 5 分ごとの受信処理を実行します。手動確認には `scripts/run-job.sh evidence-mail` を使います。

Gmail で転送先を追加した際は、Cloudflare 管理者が非公開バケットの `verification/` の最新の確認メールを取得して確認コードを Gmail 設定に入力します。コードはログや Issue に残しません。フィルタの条件（[documents-operations.md §9](documents-operations.md)）を設定し、全体転送は無効にした状態で、転送した証憑が受信箱に現れることを確かめます。一時バケットは `verification/` に短いライフサイクルを設定できます。`pending/` は取込後にアプリが削除します。未取込の受信原本を保持するため、`pending/` に期限での削除は設定しません。

転送したメールが証憑に現れないときは、Worker のログ（ひな形の `[observability]` を有効にすると残ります）で `evidence_mail_route_rejected` の `reason` を見ます。

| `reason` | 意味と直し方 |
| --- | --- |
| `authentication_failed` | 送信元の認証（DMARC）が通っていない。本人のメールなら原本ファイルをアップロードする |
| `manual_sender_not_registered` | 手動の宛先に、`MANUAL_SENDERS` にない送信元から届いた |
| `forwarder_mismatch` | 自動の宛先に、`FORWARDER` の Gmail の自動転送以外から届いた |
| `own_domain` | 自動の宛先に、`FORWARDER` と同じドメインの差出人から届いた。経費の書類なら手動で転送する |
| `not_payment` | 支払いのメールと判定しなかった。必要なら手動で転送する |
| `unknown_address` / `sender_missing` | 宛先の設定違い、差出人なし |

`ops/evidence-mail/` を変えたときは、アプリとは別に Worker を `wrangler deploy` で配備します。

取込に3回失敗した配送は非公開バケットの `failed/` へ移し、後続の取込を継続します。エラーの配送ハッシュをログで確認し、原因の解消後に該当原本を `pending/` に戻して取り込みます。

利用者の通知ジョブ `notifications` は Scheduler の設定を適用すると 5 分ごとに起動します。テスト環境では `scripts/run-job.sh notifications` で実行し、送信結果を監査ログで確認します。

## 11. API

自社の基幹システムなどから `/api/v1` を呼ぶ会社や、カレンダー連携を使う会社が作ります（設計は [27 §5](../design/27-platform.md)、呼び方は [docs/api](../api/README.md)）。`API_SERVICE` を書かなければ、サービスは増えず、配備の動きも変わりません。

1. `scripts/deploy.env` に `API_SERVICE`（例 `niho-finance-api`）と `API_SA`（専用のサービスアカウントの名前）を書く。
2. `scripts/gcp-bootstrap.sh api` で、サービスアカウントと権限（Cloud SQL クライアント、DB の接続の Secret の読み取り、証憑バケットの作成と読み取り（roles/storage.objectCreator・roles/storage.objectViewer。削除・上書き・仮置きの権限なし））を作る。
3. `scripts/deploy.sh` で配備する。終わりに API の URL が出る。
4. 画面の 設定 › 使う機能 で「外部連携」を入にし、設定 › 外部連携 で連携先とキーを作る。
5. `scripts/check-network.sh` で、専用のサービスアカウントで動き、渡した Secret が DB の接続だけであることを確かめる。

- 起動の命令は `node apps/api/server.mjs`。`/api/health`・`/api/v1/*`・`/calendar/<鍵>.ics` のほかは 404。最小 0・最大 1 台で、固定費は増えない。呼び出しの上限はプロセスの中で数えるので、最大の台数を増やすと上限もその分だけ緩む。
- `run.app` に直接届く配備では `X-Forwarded-For` の末尾を送信元に使うので、前に負荷分散を置くときは送信元の取り方を見直す。
- 渡す環境変数は `DATABASE_URL` と証憑の保管先の名前 `NIHO_FINANCE_DOCUMENTS_BUCKET`。秘密は DB の接続だけ。`PORT` は Cloud Run が入れる。
- `scripts/deploy.sh` は画面に `NIHO_FINANCE_API_ORIGIN`、API に画面の URL を渡します。
- 配備前に `_Default` の除外 `niho-calendar-<API_SERVICE>` を確認し、無ければ API の `/calendar/` のアクセスログを除外します。配備後に設定 › 使う機能 でカレンダー連携をオンにします。
- ログは 1 行の JSON（`jsonPayload.event="api"`）で、操作の名前・状態・時間・連携先の ID だけを残す。500 のときは、エラーの種類と場所（文は除く）を足す。
- 画面を使わず API だけで使う場合も、**API・ジョブ用サービス・DB** の 3 つが要る。PDF の保管・バックアップ・古い応答の消去は、ジョブが行う。
- 止めるときは 設定 › 使う機能 で「外部連携」を切にする（すべてのキーが断られる）。サービスも消すときは、`API_SERVICE` を空にしてから `gcloud run services delete` を使う。

手元では `npm run dev:api`（`http://localhost:8080`。ポートは `PORT` で変える）。

## 12. 請求書の受取ページ

[18 §23](../design/18-invoicing.md) の受取ページを使う会社だけが作ります。既定は切です。

1. 非公開の `scripts/deploy.env` に `PAGE_SERVICE` と `PAGE_SA` を指定します。画面・ジョブ・API と別の名前を使います。URL の暗号化に使う `PERSONAL_DATA_KEYSET_VERSION` も指定します。
2. `scripts/gcp-bootstrap.sh page` を実行します。専用のサービスアカウントに Cloud SQL クライアントと `niho-finance-page-database-url` の読み取りを許可します。移行ジョブの実行アカウントにもこの Secret の読み取りを許可します。
3. 公開前に Cloud Logging の `_Default` シンクに `niho-finance-page-requests` を設定します。対象は該当リージョンとサービスの `run.googleapis.com/requests` だけです。別のシンクで要求ログを保存する構成では、同じ除外を各シンクにも設定してください。
4. `scripts/deploy.sh` で配備します。移行ジョブは `NIHO_FINANCE_PAGE_DATABASE_URL` があるときだけ `niho_finance_page` を作り、実行権を 3 関数に限定します。画面とジョブには公開先の `NIHO_FINANCE_PAGE_URL` を渡します。
5. `scripts/check-network.sh` で専用アカウント、Secret、最大台数、ヘルスチェック、ログの除外を確認します。利用開始には会社のスイッチも入にします。

起動は `node apps/page/server.mjs`。公開のサービスには専用の `DATABASE_URL` だけを渡します。最大 1 台、接続は 5 本、問い合わせは 5 秒までです。アプリのログは状態の番号と処理時間だけです。

停止時は先に会社のスイッチを切り、公開サービスを削除してから `PAGE_SERVICE` を空にします。空の設定での配備は公開サービスの作成・更新を省きます。バックアップから復元したら、必要な請求書の URL を作り直してください。
