# 脆弱性診断

守りの作りは [38. 守りの 4 つの壁](../design/38-security.md) にまとめています。

外部と通信するシステムを年 1 回診断し、見つけた問題を直して再確認するまでの手順です。1 人で半日ほどで終わる範囲にしています。

結果、報告書、内部の URL は非公開側（[06 §5](../design/06-architecture.md)）に置きます。このリポジトリと Issue・PR には、未修正の問題を書きません。

## 1. 対象と時期

| 対象 | 見ること |
| --- | --- |
| 画面のサービス（`apps/web`） | 認証、役割ごとの権限、入力の扱い、ファイルの受け渡し、応答ヘッダー |
| ジョブのサービス（`/api/jobs/*`） | 外から届かないこと、トークンの検証 |
| 証憑メールの受信用 Worker（`ops/evidence-mail`） | 送信元の判定、トークンの検証 |
| コンテナ（`runtime`・`migrate`） | OS とライブラリの既知の脆弱性、含まれる秘密情報 |
| 依存ライブラリとリポジトリ | 既知の脆弱性、秘密情報の混入 |
| 公開範囲（Cloud Run・Cloud SQL・GCS） | 認証なしで開けないこと、TLS、公開設定 |

NIHO アプリなど、同じ GCP プロジェクトにあるほかのシステムは対象外です。Google Cloud と Cloudflare の基盤そのものも、提供元の責任範囲として対象に入れません。

- 時期: 毎年 12 月。認証・権限・外部連携・公開範囲を大きく変えたときは、その部分だけ配備の後に確かめ直す。
- 担当: 管理者。実施と、見つけた問題の対応の両方に責任を持つ。

## 2. 守ること

- 攻撃を伴う検査は、手元で動かした本番ビルドと架空データにだけ行う。
- 本番では、認証なしの要求が断られること、TLS、応答ヘッダー、設定の読み取りだけを行う。書き込みと負荷のかかる検査はしない。
- 道具は公式の配布元から取り、使った版とイメージのダイジェストを記録する。取る前に、その版の供給元に侵害の告知がないかを確かめる。

| 道具 | 用途 | 配布元 |
| --- | --- | --- |
| `npm audit` | 依存ライブラリ | npm に付属 |
| [Trivy](https://github.com/aquasecurity/trivy) | コンテナ、Dockerfile、依存ライブラリ | `ghcr.io/aquasecurity/trivy` |
| [OWASP ZAP](https://www.zaproxy.org/) | 画面への動的検査 | `ghcr.io/zaproxy/zaproxy` |
| [testssl.sh](https://github.com/testssl/testssl.sh) | TLS | `ghcr.io/testssl/testssl.sh` |
| [Gitleaks](https://github.com/gitleaks/gitleaks) | Git の履歴に残った秘密情報 | `ghcr.io/gitleaks/gitleaks` |

## 3. 手順

配備している版と同じコミットを取り出し、リポジトリの直下で実行します。`<…>` は置き換えます。結果は `tmp/security-review/`（Git の対象外）に出し、終わったら非公開側へ移します。

### 3.1 依存ライブラリと秘密情報

```sh
mkdir -p tmp/security-review
npm audit
gitleaks git . --redact=100 --report-path tmp/security-review/gitleaks.json
```

`npm audit` は開発用も含めて見る。Gitleaks の検出は、テストの架空の値かどうかを 1 件ずつ確かめる。

### 3.2 コンテナ

```sh
docker build --target runtime --tag niho-finance:review .
docker build --target migrate --tag niho-finance-migrate:review .
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock -v "$PWD/tmp/security-review:/out" \
  ghcr.io/aquasecurity/trivy:<版> image --scanners vuln,secret --format json --output /out/runtime.json niho-finance:review
```

`migrate` も同じように検査する。修正版があるものは直し、修正版のない OS のパッケージは、アプリから届くかどうかで判断する。

### 3.3 役割ごとの権限

[CI の煙テスト](ci.md)と同じ準備で、架空データの DB `niho_finance_ci_smoke` を作り、次を実行する。

```sh
npm -C apps/web run test:unit
npm -C apps/web run test:smoke
```

煙テストは、全画面を管理者・経理・閲覧・従業員で開き、許可と拒否を確かめる。単体テストは、すべての Server Action とルートに権限の確認があることを確かめる。加えて、手で次を見る。

煙テストでは HTML の全スクリプトの nonce を応答の CSP と照合する。管理者の画面を Chrome で開き、移動・登録・エラー表示・PDF 表示で CSP 違反が 0 件になることを確かめる。手元の Chrome は `CHROME_BIN` に実行ファイルのパスを指定する。

- 従業員が、ほかの人の申請・給与明細・年末調整の ID を直接開くと 404 になる
- 閲覧が、許可された画面から Server Action を直接呼んでも、書き込みにならない
- `NIHO_FINANCE_ENV=prod` で起動した画面は、IAP の署名がない要求と偽の署名を断る
- ジョブは、画面のサービスでは 404、ジョブのサービスでもトークンなしと偽のトークンでは 401 になる
- 許可していない形式のファイルと、中身が形式と合わないファイルは保存できない

### 3.4 画面への動的検査

煙テストの後の DB に、本番と同じビルドを管理者でつなぎ、ZAP を自動実行の計画ファイルで動かす。検査で DB の中身が変わるので、使い終わったら DB ごと捨てる。

```sh
docker run -d --name niho-finance-review -p 127.0.0.1:3400:8080 \
  -e NIHO_FINANCE_ENV=local -e NIHO_FINANCE_ACTOR=owner@example.com \
  -e DATABASE_URL='<手元の架空データの DB>' niho-finance:review
docker run --rm -v "$PWD/tmp/security-review:/zap/wrk" ghcr.io/zaproxy/zaproxy:stable \
  zap.sh -cmd -autorun /zap/wrk/plan.yaml
docker rm -f niho-finance-review
```

- 計画ファイルと、画面の URL を集めるスクリプトは、前回の診断の記録（非公開側）にあるものを使う。
- URL は全画面を対象にし、ID だけが違うものは 1 つにまとめ、画面ごとに各パラメータが 1 回ずつ入るようにする。巡回に任せると同じ画面が増えて時間内に終わらない。
- 規則は、この構成で起こりうるもの（SQL・コマンド・コードの注入、XSS、パス遡り、外部への転送、SSRF、設定ファイルの露出など）に絞る。
- 登録の多くは JavaScript から送るので、ZAP では保存した値の表示までは調べられない。架空データの名前・摘要・メモなどに `<img src=x onerror=…>` のような目印を直接入れ、全画面を開いて、HTML にそのまま出ていないことを確かめる。
- 実行ログで、選んだ規則がすべて最後まで終わったかを見る。時間切れの規則は、上限を延ばしてやり直すか、終わらなかったことを記録に残す。

### 3.5 本番の外側

- ログインしていない状態で、画面の独自ドメインと `run.app` の URL を開くと、どのパスも Google のログインに移る。
- ジョブのサービスの URL は、インターネットから開けない。
- Worker の URL は、トークンなしではすべて 404 になる。
- `scripts/check-network.sh`（[手順](deploy.md#12-ネットワーク)）の全項目が ok になる。
- IAP の許可リストと、GCS の公開アクセス防止を、`gcloud` の読み取りで確かめる。
- TLS は `docker run --rm ghcr.io/testssl/testssl.sh:<版> -p -s -S <画面の URL>` で見る。

## 4. 仕分けと対応

| 区分 | 扱い |
| --- | --- |
| 直す | 重大と高は 30 日以内、中は 90 日以内、低は次の診断までに直し、配備の後に同じ検査で再確認する |
| 問題なし | 誤検出、または前提が成り立たない理由を記録する |
| 受け入れる | 直さない理由と、見直す時期を記録する。重大と高は受け入れない |

重大度は道具の判定から始め、認証の内側か、アプリから届くか、会社のデータに影響するかで見直します。悪用できる重大な問題は、診断の時期を待たずに直します。

安全の直しを出すときは [安全の直しを出す手順](security-updates.md) に従います。

## 5. 記録

非公開側に、実施ごとに次を残します。

- 実施日、担当、対象のコミットと配備の版、対象外
- 道具の版と方法、道具が出した元の結果
- 重大度ごとの検出件数、仕分け、対応、再確認の日と結果
- 残っている問題、次回の時期と担当
