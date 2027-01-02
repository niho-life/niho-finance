# NIHO Office

## 要る物

- サーバーか PC を 1 台用意します。
- 作成済みのイメージで使う場合は、メモリ 2 GB・空き 8 GB を用意します。
- 本体を作り直す場合は、メモリ 4 GB・空き 10 GB を用意します。
- 登録する記録と控えの分は別に用意します。
- Windows と Mac には Docker Desktop を入れて起動します。
- Linux には Docker Engine（28 以上）と Docker Compose を入れます。
- Linux のサーバーでは、先に OS の自動更新と時刻の自動合わせを入にします。
- 会社で使う場合は、画面の住所になるドメイン（例 `finance.example.com`）を用意します。

配布イメージは `@IMAGE@` です。
Intel・AMD の 64 ビット機では `amd64`、Apple シリコンなどの ARM 64 ビット機では `arm64` のファイルを使います。
tar ファイルは `compose.yaml` と同じフォルダに置きます。
起動時にイメージが無ければ、その場で作ります。
Linux で自分の番号が 1000 と異なる場合は、初回の setup より先に下の「困ったとき」の番号を設定します。

## 試す

1. 配布物を展開します。
2. `compose.yaml` のあるフォルダで端末を開きます。
3. `docker compose run --rm setup` を実行します。
4. `local` を選び、API を試すときだけ `yes` を選びます。
5. `docker load -i @ARCHIVE@-amd64.tar` を実行します（ARM は `arm64` に置き換えます）。
6. `docker compose up -d` を実行します。
7. [http://localhost](http://localhost) を開きます。

本体を作り直す場合は 5 と 6 の代わりに `docker compose up -d --build` を実行します。

この PC からログインなしで使えます。
試用には架空の情報を使います。
会社で使うときは新しいフォルダで始めます。

## 会社で使う

会社で使うときは Cloudflare Access で社員を確認し、サーバーから外向きに接続する方法が標準です。
Cloudflare は通信の中身を復号できる位置に入ります。

1. Cloudflare Access で画面のドメイン全体を守るアプリケーションを作ります。
2. 許可する社員のメールに最初の管理者を加え、2 段階認証を必須にします。
3. API を使う場合は、同じドメインの `/api/v1` に別のアプリケーションを作ります。
4. API には Service Auth の方針を設定し、連携先専用のサービストークンを発行します。
5. Cloudflare Tunnel を作り、画面のドメインの接続先を `http://proxy:80` にします。
6. トンネルの「Protect with Access」を入にし、画面のアプリケーションを選びます。API を使う場合は API のアプリケーションも選びます。
7. `compose.yaml` のあるフォルダで `docker compose run --rm setup` を実行します。
8. `company` を選び、ドメインと最初の管理者のメールを入力します。
9. `cloudflare` を選び、チーム名、画面の AUD（アプリケーションの識別番号）、トンネルのトークンを入力します。
10. API を使う場合だけ `yes` を選び、API 用の AUD を入力します。
11. `docker load -i @ARCHIVE@-amd64.tar` を実行します（ARM は `arm64` に置き換えます）。
12. `docker compose up -d` でトンネルをつなぎます。
13. 最初の管理者で `https://` にドメインを続けた住所を開きます。
14. ログインしていないブラウザでは画面を開けないことを確認します。
15. SSH の鍵や事業者の管理画面でサーバーを管理できることを確認します。
16. 事業者のファイアウォールで外からの接続を閉じます。
17. `docker compose run --rm setup check` で公開先とログインの制限を確認します。

本体を作り直す場合は 11 と 12 の代わりに `docker compose up -d --build` を実行します。
「ここでは確かめられない」と出た項目は、スマートフォンなど別の回線から確認します。
サーバーの公開 IP アドレス（IPv6 もあれば両方）を `http://` と `https://` で開き、つながらなければ閉じています。
API を使う場合は、サービストークンを付けた `/api/v1/openapi.json` が開けることも確認します。
事業所を登録します。
サーバーは使う間ずっと起動しておきます。
Windows ではフォルダへのアクセスを自分だけに制限します。

### 署名した版を使う

Linux のサーバーでは、署名を確かめた版だけを動かせます。
上の 7 から 12 の代わりに次の手順を使います。

1. 会社のフォルダを作り、所有者を管理者（root）以外の利用者にします。
2. 購入時の文書で、導入の道具と根の公開鍵（`root.pem`）のハッシュを照らします。
3. `sudo bash install.sh <会社のフォルダ> <機能> root.pem <Node のハッシュ>` を実行し、文書にある指紋を入力します。
4. 上の 8 から 10 の項目を入力します。終わると画面が起動します。

会社のフォルダは管理者だけが書ける所に置き、専用の部分を作る人には `apps/web/own` と `own-dist` だけを渡します。
この文書の `docker compose` は `sudo niho-office compose` に読み替えます。設定一式とイメージは署名した物だけを使います。
今のフォルダから移るときは、先に「別のサーバーへ移す」の 1 から 3 を行い、導入の後に控えを復元します。

## ログインをつなぐ

Cloudflare での復号を許可できない場合は OpenID Connect や引き継ぎを選びます。
この場合はドメインをサーバーの公開 IP アドレスに向け、外からの TCP 80 番と 443 番を許可します。
Caddy が自動で証明書を取り、サーバーで HTTPS の通信を復号します。

登録画面には setup が表示する戻り先 URL をそのまま貼ります。
引き継ぎも使う場合は選択肢に `+handoff` を付けます。

### Google（google）

1. Google Cloud でプロジェクトを選びます。
2. Google Auth Platform の同意画面で利用者を許可します。
3. 「クライアント」で「ウェブ アプリケーション」を作成します。
4. 「承認済みのリダイレクト URI」に戻り先 URL を登録します。
5. クライアント ID とクライアント シークレットを setup に入力します。

### Microsoft（microsoft）

1. Microsoft Entra ID の「アプリの登録」で新しいアプリを作成します。
2. この組織だけのアカウントを選びます。
3. 「Web」のリダイレクト URI に戻り先 URL を登録します。
4. 「証明書とシークレット」で新しいクライアント シークレットを作成します。
5. ディレクトリのテナント ID とアプリケーション ID を setup に入力します。
6. シークレットの「値」を入力します。
7. メールの項目は `email` を選びます。

組織が利用者名を管理し、登録メールと一致する場合だけ `preferred_username` も使えます。

### ほかの OpenID Connect（oidc）

1. ログインを提供するサービスに戻り先 URL を登録します。
2. 発行元の HTTPS の URL、クライアント ID、秘密を入力します。
3. 確認済みのメールを返すようにします。

## 最初にすること

各版の初期設定を下に示します。顧客・案件の版には受注・粗利と工数が含まれます。

<!-- start -->

## 自社のシステムとつなぐ

- 引き継ぎ（`handoff`）では、自社のログイン画面の URL を setup に入力します。
- 自社のサーバーに `.env` の `NIHO_FINANCE_APP_URL` と `NIHO_FINANCE_HANDOFF_SECRET` を安全に渡します。
- [見本](docs/integration/samples/handoff.mjs) を使い、ログイン済みの本人のメールから毎回新しいフォームを作ります。
- Cloudflare Access を使う連携先は、API キーに加えてサービストークンの ID と秘密を `CF-Access-Client-Id` と `CF-Access-Client-Secret` に送ります。
- API（自動で読み書きする窓口）は「設定 › 使う機能」で「外部連携」を入にします。
- 「設定 › 外部連携」で連携先と必要な権限を登録します。
- 発行したキーを自社のサーバーで保管します。
- `/api/v1/openapi.json` で操作と項目を確認します。
- キーは `Authorization: Bearer` に続けて送ります。
- 書き込みには操作ごとに異なる `Idempotency-Key` を付けます。
- 変化の知らせは連携先の詳細で通知先を登録します。
- 社内へ知らせるときは、`.env` に `NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS=hooks.example.com,notify.example.com:8443` のように HTTPS の送り先を並べます。ポートを省くと 443 番です。
- 社内の認証局を使うときは `certs` に PEM 形式の証明書を置き、`.env` に `NODE_EXTRA_CA_CERTS=/certs/company.pem` を設定します。
- CSV（表のファイル）は各画面の取込や書き出しから使います。

設定を変えたら `docker compose up -d` を実行します。

## 自社に合わせて変える

自社の DB に接続する構成では、`niho_finance` または `niho_finance_*` 以外の名前を使うときに `.env` の `NIHO_FINANCE_DATABASE_NAME` にその名前を指定します。

### 会社専用の部分

`apps/web/own/` に置きます。見本と手順は [AGENTS.md](apps/web/samples/AGENTS.md) にあります。Windows・Mac・Linux とも同じ手順です。

1. 専用の部分を作ります。出力は `own-dist/current/` に入ります。本体は作り直しません。

   ```text
   docker compose run --rm own-build
   ```

2. `docker compose up -d` を実行します。
3. 「設定 › 会社専用の部分」で内容を確認し、承認待ちなら「承認して使い始める」を押します。

利用を止めるときは `own-dist/current/` を消して `docker compose up -d` を実行します。専用の表は残ります。

### 本体を変える場合

本体を変更したときは `docker compose up -d --build` で作り直します。

### 本体を手元の PC で作ってサーバーへ運ぶ

1. PC で変更済みの `compose.yaml` のあるフォルダを開きます。
2. `docker buildx build --platform linux/amd64 -t @IMAGE@ --output type=docker,compression=gzip,force-compression=true,dest=@ARCHIVE@-amd64.tar .` を実行します（ARM のサーバーなら両方の `amd64` を `arm64` に置き換えます）。
3. 同じ版のソースと専用の部分をサーバーに写します。サーバーの `.env` と `backups` はそのまま使います。
4. 作った tar ファイルをサーバーの同じフォルダに運びます。
5. サーバーで `docker load -i @ARCHIVE@-amd64.tar` を実行します（ARM は `arm64` に置き換えます）。
6. サーバーで `docker compose up -d` を実行します。

## 控えと戻し方

日本時間の午前 3 時台に `backups` に控えを作ります。
控えは 14 日分残ります。
外へ送らない場合は、`.env` と `backups` を別の場所にも暗号化して保管します。
復元すると控えの後の変更は消えます。

1. 利用者に作業を止めてもらいます。
2. `backups` から戻す日時の `.dump` の名前を確認します。
3. 同じ名前に `.files` が付いたファイルも一緒に置きます。
4. `docker compose run --rm restore <控えの名前>` の `<控えの名前>` をファイル名に置き換えて実行します。
5. `docker compose up -d` を実行します。

### サーバーの外へ送る

公式の文書で設定を確認しました（2027 年 1 月）。実際の接続は確かめていません。

| 置き場 | 鍵の権限 | 消せない設定 | リージョンの値 |
| --- | --- | --- | --- |
| Amazon S3 | `s3:PutObject` だけ | Object Lock の既定の保持（COMPLIANCE） | 例 `ap-northeast-1` |
| Google Cloud Storage | Storage オブジェクト作成者だけのサービスアカウントの HMAC キー | 保持ポリシー | `auto` |
| Wasabi | `s3:PutObject` だけ | Object Lock（バケットを作るときに有効にする）の既定の保持（COMPLIANCE） | 例 `ap-northeast-1` |
| Backblaze B2 | バケットを限った `writeFiles` だけ | Object Lock の既定の保持（COMPLIANCE） | 例 `us-west-004` |
| Cloudflare R2 | バケットを限った Object Read & Write | バケットのロック | `auto` |

ほかの S3 互換の置き場も、setup で「消せない」と出れば使えます。
保持と自動の削除は同じ日数を目安にします（例 90 日）。
確定すると短くできないので、最初は短い日数で試します。

1. 置き場で鍵と保持を設定します。
2. `docker compose run --rm offsite-setup` を実行します。
3. 置き場の住所、リージョン、バケット、アクセスキー、秘密のキーを入力します。
4. 復元の鍵（`offsite-key.txt`）を PC とパスワード管理などの 2 か所に保管します。
5. PC のファイルから `AGE-SECRET-KEY-1` で始まる行を貼り付けます。確認できるとサーバーのファイルは消えます。
6. `docker compose up -d` を実行します。
7. 「設定 › 書き出しとバックアップ」で「毎日の控え」を確認します。

控えと `.env` を暗号化して毎日送ります。
鍵を失うと外の控えは開けません。
後から鍵を確かめるときは `docker compose run --rm offsite-setup --confirm` を実行します。
送信を止めるときは `docker compose run --rm offsite-setup --off` と `docker compose rm -sf offsite` を順に実行します。

### サーバーを失ったとき

1. 新しいサーバーに同じ版の配布物を展開し、イメージを読み込みます。
2. そのフォルダに `offsite-key.txt` を置きます。
3. 置き場の管理画面で読み取りと一覧の権限を持つ鍵を作ります。
4. `docker compose run --rm offsite-fetch` を実行し、読み取り用の鍵を入力します。
5. 表示された 3 行を順に実行します。
6. 鍵のファイルを消し、読み取り用の鍵を無効にします。

乗っ取りの後は `offsite-fetch` の後に異常の前の日の控えの名前を付けます。
PC で個別に開くときは `age -d -i offsite-key.txt` に続けて暗号化したファイルの名前を指定します。

### 別のサーバーへ移す

1. 利用者に作業を止めてもらいます。
2. 今のサーバーで `docker compose exec backup bash /releases/current/backup.sh snapshot` を実行し、表示された控えの名前を控えておきます。
3. 今のサーバーで `docker compose down` を実行します。データは残ります。
4. フォルダを `.env` と `backups` ごと新しいサーバーに写します。
5. 新しいサーバーで同じ版のイメージを読み込みます。
6. `docker compose run --rm migrate` を実行します。
7. `docker compose run --rm restore <控えの名前>` を実行します。
8. `docker compose up -d` を実行します。
9. Cloudflare を使わない場合は、DNS の接続先を新しいサーバーに変えます。

戻し終わる前に `docker compose up -d` を実行すると、空の画面が公開されます。

## 新しい版にする

### 署名した版

毎晩、日本時間の 2 時から 3 時台に、同じ X.Y の安全の直しのうち、移行がなく、つなぎ口の番号が合う最新版を自動で当てます。停止中に逃した分は起動後に 1 回確認します。手動の構成変更・控え・復元・更新が進行中なら鍵ごとに 30 分まで待ちます。

自動更新は既定で入です。切は `sudo systemctl disable --now niho-office-update.timer`、入は `sudo systemctl enable --now niho-office-update.timer` を実行します。

「設定 › 会社情報」で版と最終確認日・最終更新日を確認します。管理者の「要対応」に出た操作を端末で実行します。

- `sudo niho-office update --check` で確認し、`sudo niho-office update` で更新元・機能・つなぎ口が合う最新版を当てます。版を指定するときは末尾に `X.Y.Z` を付けます。
- 構成が違うときは `sudo niho-office compose up -d` を実行してから更新します。
- 前の版に戻したときは、原因を確認して手動で当てるか、次の安全の直しを待ちます。
- 途中で止まったときは `sudo niho-office update` を実行します。移行を含み控えの名前が記録済みなら、表示された控えから DB と証憑を戻すか選びます。復元の途中で止まったら同じ操作で復元をやり直します。
- 更新は使用中の専用の部分を引き継ぎます。新しい専用の部分は `sudo niho-office compose up -d` で切り替えます。最新の移行前の控えは 14 日を過ぎても残します。

### 配布物を上書きする場合

1. 今のフォルダに新しい版を上書きします。
2. `docker load -i @ARCHIVE@-amd64.tar` を実行します（ARM は `arm64` に置き換えます）。
3. `docker compose up -d` を実行します。

自社で変更する場合は、最初の版を git の `release` ブランチに記録しておきます。
自社で変更する作業は `company` ブランチで行います。
新しい版は `release` に上書きして記録します。
`company` に戻ってから次の 5 行を実行します。

```text
git add -A
git commit -m "自社の変更"
git merge release
git status
docker compose up -d --build
```

手元の PC で作る場合は、最後の行の代わりに「本体を手元の PC で作ってサーバーへ運ぶ」の手順を使います。

## 困ったとき

| 症状 | 確かめ方 | 直し方 |
| --- | --- | --- |
| Linux で書き込めない | `id -u` と `id -g` で自分の番号を確認します。 | 端末で `export FINANCE_UID=$(id -u) FINANCE_GID=$(id -g)` を実行してから setup を実行します。 |
| 起動できない | `docker compose logs prepare migrate` で理由を確認します。 | Docker を起動してから下の対処を確認します。 |
| prepare が止まる | `docker compose logs prepare` で setup の案内を確認します。 | 既存の会社は控えの `.env` を戻します。初回は `docker compose run --rm setup` を実行します。 |
| 専用の部分の更新 | `docker compose logs migrate` を確認します。 | `docker compose run --rm own-build` に続けて `docker compose up -d` を実行します。 |
| 画面が開かない | `docker compose logs proxy` を実行します。 | 80 番と 443 番を使う別のアプリを止めます。 |
| 証明書が取れない | DNS の接続先を確認します。 | 公開 IP とルーターの設定を直します。 |
| ログインできない | 戻り先と登録メールを確認します。 | 登録先を直してログインし直します。 |
| 更新できない | `docker compose logs migrate` で理由と控えを確認します。 | 失敗した移行が残る場合は利用を止めます。控えを戻してから修正版を使います。 |
| 空き容量が減った | `docker system df` を実行します。 | `docker image rm` に前の版の名前を続けて実行し、前の版を消します。自分で作り直している場合は `docker builder prune` で一時ファイルも消します。 |
| 外へ送れない | 「毎日の控え」で理由を確認します。 | 置き場の設定と書き込み権限を確認し、offsite-setup をやり直します。 |
| 控えが無い | `docker compose logs backup` を実行します。 | 空き容量とフォルダの書き込み権限を確保します。 |
