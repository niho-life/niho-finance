# 鍵の発行と更新（S8）

値は Secret Manager にだけ置きます。ローカルの `.env`・`scripts/deploy.env`・Issue・PR・この文書に値を書きません（[06 §5](../design/06-architecture.md)）。読む権限は実行サービスアカウント（`niho-finance-runner`）だけで、Secret ごとに `roles/secretmanager.secretAccessor` を付けます。

## 1. 一覧

| Secret | 使う所 | 中身 | 更新 |
| --- | --- | --- | --- |
| `niho-finance-database-url` | 画面・ジョブ（`DATABASE_URL`）、migrate ジョブ（`NIHO_FINANCE_APP_DATABASE_URL`）、API（[deploy.md §11](deploy.md#11-api)。専用のサービスアカウントが読む唯一の Secret） | アプリ用ロール `niho_finance_app` の接続 URL | 年 1 回 |
| `niho-finance-migrate-database-url` | migrate ジョブ（`DATABASE_URL`） | migration 用ロール `niho_finance_migrate` の接続 URL | 年 1 回 |
| `niho-finance-smtp-password` | 画面・ジョブ（`NIHO_FINANCE_SMTP_PASSWORD`） | 送信元アカウントのアプリパスワード | 年 1 回 |
| `niho-finance-stripe-key-<name>` | 画面・ジョブ（`NIHO_FINANCE_STRIPE_KEY_<NAME>`。口座の取込の設定の「鍵の名前」） | Stripe の制限付きキー（読み取り専用） | 年 1 回（[07 §6](../design/07-operations.md)） |

接続 URL の形は `postgresql://<role>:<password>@localhost/niho_finance?host=/cloudsql/<接続名>`（Cloud SQL コネクタの Unix ソケット）。パスワードは英数字だけ（`scripts/db/migrate.sh` が URL から取り出すため）。

### 会社専用の部分

`apps/web/own/` がある場合だけ、`scripts/gcp-bootstrap.sh resources` で `niho-finance-own-database-url` を用意します。画面と移行ジョブには `OWN_DATABASE_URL` として渡します。更新時は英数字の新しいパスワードで URL の版を足し、移行を含む配備を行います。

## 2. 発行

- DB の 2 ロール: `scripts/gcp-bootstrap.sh resources` がパスワードを生成して Secret に入れる。migration 用ロールは Cloud SQL の API で作り（テーブルの所有者）、アプリ用ロールは migrate ジョブが `niho-finance-database-url` の値から `CREATE ROLE … LOGIN NOCREATEDB NOCREATEROLE` で作る（superuser ではない。Cloud SQL では属性 `NOSUPERUSER` を書くことも拒まれるので既定に任せる）。パスワードは画面にもログにも出ない。
- SMTP のアプリパスワード: 送信元の Google アカウントで 2 段階認証を有効にし、「アプリパスワード」を発行して、発行した人が自分で入れる。端末で次を実行し、表示された 16 文字を貼り付ける（画面に出ない。空白は除かれる。16 文字の英数字でなければ何も保存せずに止まる）:

```sh
scripts/set-smtp-password.sh
```

スクリプトは Secret に新しい版を足し、`scripts/deploy.sh --no-build`（いま動いているイメージのまま、サービスを新しい版で起動し直す）と `scripts/run-job.sh mail-check` まで続けて行う。「[NIHO Office] 送信の確認」が届けば完了。Google アカウントのパスワードを変えるとアプリパスワードは無効になる。そのときは毎朝の `calendar-notify` が SMTP のログインで失敗し、「ジョブの失敗」のアラートが届くので、発行し直す。

設定 › 送信メール に登録した会社では、この Secret を送信に使わない。アプリパスワードは画面から入れ直し、個人情報の鍵で暗号化してデータベースに置く。3 回続けて断られると送信を止め、要対応に出す。控えから復元した後と、鍵を変えて読めなくなったときも止まるので、設定の画面から試しに送って切り替える。

- Stripe: 法人アカウント（D4）で制限付きキー（Balance transactions / Payouts / Charges / Invoices の read だけ）を発行し、口座の取込の設定に「鍵の名前」（例 `NIHO_FINANCE_STRIPE_KEY_PLATFORM`）を入れてから、端末で `scripts/set-stripe-key.sh NIHO_FINANCE_STRIPE_KEY_PLATFORM` を実行してキーを貼り付ける（画面に出ない。`rk_live_` / `rk_test_` で始まらなければ保存しない）。スクリプトは Secret `niho-finance-stripe-key-platform` を作って版を足し、実行サービスアカウントに読み取りを許し、`scripts/deploy.sh --no-build` まで行う。以後の配備でも自動で結ばれる。

## 3. 更新（ローテーション）

順序はいつも「新しい版を足す → 配備し直す → 古い版を無効化する」。配備は `scripts/deploy.sh --no-build`（いま動いているイメージのまま、サービスとジョブが最新の版で起動する。Secret は `latest` を参照し、インスタンスの起動時に読まれる）。

| 鍵 | 手順 |
| --- | --- |
| migration 用ロール | 新しいパスワードを作る → `gcloud sql users set-password niho_finance_migrate --instance <instance> --password '<new>'` → 新しい URL を `niho-finance-migrate-database-url` に足す → `scripts/deploy.sh --no-build` |
| アプリ用ロール | 新しい URL（パスワードだけ変える）を `niho-finance-database-url` に足す → `scripts/deploy.sh --no-build`（migrate ジョブが `ALTER ROLE … PASSWORD` を流してからサービスが上がる） |
| SMTP | 新しいアプリパスワードを発行して `scripts/set-smtp-password.sh`（足す → 起動し直す → 送信の確認）→ 届いたら Google 側で古いアプリパスワードを削除 |
| Stripe | 新しい制限付きキーを発行して `scripts/set-stripe-key.sh <鍵の名前>`（足す → 起動し直す）→ 取込の設定で「同期」が通ったら Stripe 側で古いキーを失効し、古い版を無効化 |

古い版: `gcloud secrets versions disable <n> --secret <name>`（しばらく置いてから `destroy`）。

## 4. ローカル

`.env` は docker compose の使い捨ての値だけ。本番の Secret をローカルに写さない。メールはローカルでは `NIHO_FINANCE_MAIL=log`（送らずログに出す）。

## 5. 個人情報の鍵セット

画面とジョブの両サービスに、Secret Manager の `niho-finance-personal-data-keyset` の版番号を固定して `NIHO_FINANCE_PERSONAL_DATA_KEYS` として渡します。設定形は `{"active":"v1","keys":{"v1":"<32-byte-base64url>"}}`。値は端末ログに出さず、実行サービスアカウントに対象の Secret の読取りだけを許可します。[Cloud Run の Secret](https://docs.cloud.google.com/run/docs/configuring/services/secrets)

1. 新しいランダムな 32 バイト鍵を作り、既存の鍵とともに新しい Secret の版に追加します。最初は従来の鍵を active にしたままデプロイし、切戻しに使える版でも両方の鍵を読めるようにします。
2. 次の版で新しい鍵を active に設定し、`PERSONAL_DATA_KEYSET_VERSION` をその版番号に変えてデプロイします。設定の読取りと暗号文の復号を、架空データの検証で確認します。
3. 保存データを新しい鍵で暗号化し直して件数を確認します。旧鍵で暗号化されたデータと保持中のバックアップがなくなり、切戻しにも不要になった後に旧鍵を外します。

## 6. 銀行 API のトークン

銀行のトークンは Secret Manager ではなく、暗号化して DB に置きます。Secret Manager に置くのは、その暗号鍵（`NIHO_FINANCE_BANK_TOKEN_KEY`）とクライアントシークレット（`NIHO_FINANCE_GMO_AOZORA_CLIENT_SECRET`）です。Secret は本番の接続の日に作り、実行サービスアカウントにだけ読取りを許可します。設計は [19 §2.3〜§2.5](../design/19-bank-api.md)。

### 接続をやめる

1. 設定 › 口座 › 銀行 API の接続 で「接続を外す」を押します。保存したトークンは DB から消えます。取り込んだ明細は残ります。
2. 銀行の画面で API 連携を止めます。銀行の仕様に認可を取り消す API は無いので、1 だけでは、銀行の側の認可が期限まで有効なことがあります。
   - 銀行の Web サイトにログインし、お客さま情報（申込・設定） › セキュリティ › オープン API 連携 を「利用しない」にします。
   - ビジネス ID 管理を使っている場合は、ビジネス ID 管理（電子証明書）発行 › グループ一覧 でグループを選び、その他設定 の オープン API 連携 も確かめます。
   - この設定は、同じ銀行につないでいる**ほかのサービスの連携も止めます**。先に、ほかに連携が無いかを確かめます。
   - 画面の名前は [銀行の FAQ](https://help.gmo-aozora.com/faqs/6686541defe214ffd6342ae4/) によります。この会社の口座の画面では、まだ確かめていません（接続の日に確かめる）。

口座を無効にしただけのときは、トークンは次の毎日の同期で消えます。すぐに消すときは「接続を外す」を使います。

### 漏えいの疑いがあるとき

上の 1 と 2 をすぐに行い、銀行の API の窓口に認可とクライアントシークレットの無効化を依頼します。その後、暗号鍵を差し替えます。

### 暗号鍵を差し替える

1. 新しい鍵を Secret の版に足し、画面とジョブの**両方**のサービスを新しい版で起動し直します。片方だけが古い鍵のままだと、もう片方が保存したトークンを復号できず、消してしまいます。
2. 次の同期で「再接続が必要」になり、古い鍵で暗号化したトークンは DB から消えます。
3. 設定 › 口座 › 銀行 API の接続 で「再接続する」を押します。前回の続きから取り込みます。
4. 古い版を無効化し、DB の自動バックアップの保持期間が過ぎてから破棄します。漏えいの疑いがあるときは、待たずに破棄します。

### 消した後に残るもの

DB から消しても、自動バックアップ（7 世代）と復旧用のログ（7 日）には、およそ 8 日間、暗号文が残ります。その後のクラウドの媒体からの削除は、[事業者の公表](https://docs.cloud.google.com/docs/security/deletion)で最大およそ 180 日です。トークンがある間に手動でバックアップを取ったら、自動では消えないので、用が済み次第消します。会計の日次バックアップ（10 年保持）には、トークンを書き出しません。
