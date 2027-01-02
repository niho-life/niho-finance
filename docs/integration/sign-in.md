# 自社運用の画面のログイン

## 共通の準備

移行を流し、画面のサーバーで次を設定する。OpenID Connect と引き継ぎは併用できる。少なくとも 1 方式を設定し、再起動する。

- `NIHO_FINANCE_ENV=prod`、`NIHO_FINANCE_APP_URL=https://example.co.jp`。画面の origin を指定する。開発時は `http://localhost:3000` も使える。
- `NIHO_FINANCE_IAP_AUDIENCE` は空にする。IAP と混在すると要求を拒否する。
- 新しい DB では `NIHO_FINANCE_FIRST_OWNER=owner@example.com` を設定する。その人がログインして「設定 › 利用者」で管理者として登録し、他の利用者のメールと役割を追加する。無効にした人のセッションはその場で終了する。
- 画面と自社システムの時計を合わせる。リバースプロキシやアクセスログでは、クエリ・本文・Cookie・認証ヘッダーを記録しない。特に戻りの URL には認可コードが付く。

OpenID Connect の開始時は、別のアカウントを選べるよう発行元にアカウント選択を求める。ログアウトで終了するのはこの画面のログイン。

## Cloudflare Access

1. 画面のドメイン全体を守る Access アプリケーションを作り、社員のメールを許可して 2 段階認証を必須にする。
2. `NIHO_FINANCE_ACCESS_TEAM=example-team`、`NIHO_FINANCE_ACCESS_AUDIENCE` に画面の AUD（英数字 64 文字）を設定する。
3. `NIHO_FINANCE_APP_URL=https://example.com` と `NIHO_FINANCE_FIRST_OWNER=owner@example.com` を設定する。
4. IAP・OpenID Connect・引き継ぎ・`NIHO_FINANCE_EMBED_ORIGINS` は空にする。

画面は要求ごとに `Cf-Access-Jwt-Assertion` の署名を検証し、署名されたメールで利用者を引く。
初代管理者は設定したメールだけが登録できる。
ログアウトは Access のログアウト先に移る。

401 ならチーム名・AUD・時計・公開鍵の取得とトンネルの「Protect with Access」を確認する。
未登録なら Access の方針と画面の利用者登録の両方を確認する。
API を使う場合は `/api/v1` に Service Auth のアプリケーションを作り、別の AUD を API の `NIHO_FINANCE_ACCESS_API_AUDIENCE` に設定する。

## Google

1. Google Cloud で OAuth 同意画面を設定し、利用するアカウントを許可する。ウェブアプリケーションの OAuth クライアントを作り、承認済みのリダイレクト URI に `https://example.co.jp/sign-in/callback` を登録する。
2. `NIHO_FINANCE_OIDC_ISSUER=https://accounts.google.com` とし、発行されたクライアント ID と秘密を `NIHO_FINANCE_OIDC_CLIENT_ID` と `NIHO_FINANCE_OIDC_CLIENT_SECRET` に設定する。
3. `NIHO_FINANCE_OIDC_NAME` と `NIHO_FINANCE_OIDC_EMAIL_CLAIM` は空でよい。「Google でログイン」で確認済みメールを使う。

## Microsoft

1. Microsoft Entra ID のアプリの登録で、単一テナントを選ぶ。Web のリダイレクト URI に `https://example.co.jp/sign-in/callback` を登録し、クライアント シークレットを作成する。
2. アプリケーション ID を `NIHO_FINANCE_OIDC_CLIENT_ID`、秘密の**値**を `NIHO_FINANCE_OIDC_CLIENT_SECRET` に設定する。発行元は `https://login.microsoftonline.com/<ディレクトリのテナント ID>/v2.0` に実際の ID を入れて `NIHO_FINANCE_OIDC_ISSUER` に設定する。
3. `NIHO_FINANCE_OIDC_NAME=Microsoft` とする。確認済みメールを返さない場合は、組織が利用者名を管理し、登録メールと一致することを確認してから `NIHO_FINANCE_OIDC_EMAIL_CLAIM=preferred_username` を設定する。この設定はテナントの GUID を含む上記の発行元に限り使え、ID トークンの `tid` もその GUID と一致する必要がある。利用者名の変更・再割り当て時は登録も見直す。共通の発行元（common、organizations、consumers、{tenantid}）は使えない。

## 自社システムからの引き継ぎ

両方のサーバーに同じ `NIHO_FINANCE_HANDOFF_SECRET` を設定する。暗号学的乱数から作った 32 文字以上の秘密を使い、API キーとは分ける。画面のサーバーに `NIHO_FINANCE_HANDOFF_SYSTEM_URL=https://system.example.co.jp/start` も必ず設定する。フォームを返すページの origin に合わせる。POST の `Origin` が `https://system.example.co.jp` と完全に一致する場合だけ受け付ける。引き継ぎだけの会社ではログイン画面からこの URL に戻れる。

控えから復元したら、利用を再開する前に両方のサーバーで引き継ぎの共有秘密 `NIHO_FINANCE_HANDOFF_SECRET` を取り替える。

自社システムのサーバーが、認証済みの本人のメールから毎回新しい JWT を作る。ヘッダーの `alg` は `HS256`。秘密の UTF-8 バイト列で署名する。

| 項目 | 値 |
| --- | --- |
| `email` | `owner@example.com` |
| `aud` | `https://example.co.jp`（画面の origin、末尾の / なし） |
| `iat` | 発行時刻（Unix 秒） |
| `exp` | 失効時刻（Unix 秒）。発行後 60 秒以内 |
| `jti` | 毎回異なる 16 文字以上の乱数 |

ブラウザにフォームを返し、`POST /sign-in/handoff` に `ticket` と任意の `next`（例 `/me`）を送る。本文は 8 KiB まで。URL に札を載せない。フォームを返す応答にも `Cache-Control: no-store` を付ける。フォームを返すページに `Referrer-Policy: no-referrer` を付けない。`Origin` が `null` になり、引き継ぎが拒否される。

[PHP](samples/handoff.php)・[Node.js](samples/handoff.mjs)・[Python](samples/handoff.py) はサーバーでフォームを作る見本。サーバーの設定から画面 URL（末尾の / を除いた origin。既定のポート番号は省く）と秘密を読み、`SIGNED_IN_EMAIL` に本人のメールを渡す。ブラウザから渡されたメールで署名しない。

## 断られたとき

- 期限切れなら、時計のずれ（許容 5 秒）と発行からの時間を確認し、最初からやり直す。OpenID Connect の途中のクッキーは 10 分で消える。
- 使用済みなら、自社システムから新しい札を発行する。ログアウト後も同じ番号は使えない。
- 確認できないときは、戻り先・発行元・クライアントの設定とブラウザのクッキーを確認する。引き継ぎなら署名方式、秘密、宛先、本文の大きさを照合する。
- 未登録なら、管理者にメールと有効状態を確認してもらう。利用者が 0 人なら最初の管理者の設定を確認する。
- `/api/health` の `iap: "not-configured"` は自社運用での正常な表示。Access は画面の URL を直接開く。OpenID Connect と引き継ぎは `/sign-in` で確認する。

## 埋め込み

親に `<iframe name="finance"></iframe>` を置き、見本のフォームの `target="finance"` とそろえます。通常の画面で開く場合は target を外します。
