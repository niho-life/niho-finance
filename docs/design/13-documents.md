# 13. 証憑（S6 の画面仕様）

[05 画面と体験](05-ui-ux.md) §2.2・§2.6 と [03 法令対応](03-compliance.md) §3 の詳細。証憑のアップロード・保管・検索・詳細・紐づけ・無効化・差し替え、設定の「証憑の規程」、ファイルの保存層、索引簿の書き出し、電子帳簿保存法の文書を定めます。未整理・未紐づけの証憑は要対応の記録に表示し、帳簿の保管一覧は別の入口にして原本と台帳の関係を保ちます。画面のタブ名は「要対応」にそろえます。

## 1. 方針と不変条件

- 証憑は電子取引データ（電子帳簿保存法 7 条）の保存庫。ファイル本体は GCS（本番）またはローカルのフォルダ（開発）に置き、Document 行が検索項目・SHA-256・形式・大きさ・保存者・保存日時を持つ。
- 追記のみ。Document は削除できず、storage_key / sha256 / byte_size / mime は変えられない。誤った証憑は「無効」（理由と日時を残し、ファイルも紐づけも残す）、差し替えは新しい行と supersedesId で表す。無効は戻せない。例外は、画面から預けて一度も使っていない写真だけ（§4.2）。
- 電子取引データの真実性の措置は事務処理規程方式で、タイムスタンプに頼らない（[03 §3.2](03-compliance.md)）。紙を撮った写真に付けるタイムスタンプは任意の機能（§4.3）。システム側は SHA-256 の記録・追記のみ・監査ログで規程を裏づける。
- 検索要件（取引年月日・取引金額・取引先。日付と金額は範囲、2 項目以上の組み合わせ）は v1 から満たす。3 項目は保存時には任意にし、どれかが空のものは「未整理」とする。未整理または未紐づけの有効な証憑は「要対応 › 記録」に出す。帳簿の証憑一覧には全件・無効・検索結果を保管する。取込 CSV は明細の各行が日付・金額・相手を持つため未整理には数えない。
- 同じファイル（SHA-256 が同じ）の再アップロードは新しい行を作らず、無効でない既存の証憑に結ぶ。
- メールの添付で取引の書類ではないものは原本に保存し、証憑の一覧・検索・要対応・月次確認から外す。既存の証憑をメールの添付に戻す場合は、仕訳や明細に紐づいていないことを確認し、理由と操作者を監査する。再び証憑にできる。無効化の履歴は変更しない。
- 監査ログの action: document.create / document.keep / document.discard / document.update / document.link / document.unlink / document.void / document.export / records_policy.save。
- 金額は税込の整数円、日付は暦日。内部の識別子・SHA-256・読み取りモデル名・費用は通常画面に出さない。必要な証跡は索引 CSV と詳細情報に残す。

## 2. ルートと殻

| ルート | 画面 |
| --- | --- |
| /record?type=evidence | 証憑を預ける。アップロード・撮影 |
| /actions?category=record&source=document | 未整理・未紐づけ証憑を含む、要対応の記録 |
| /books?tab=evidence | 証憑のすべて・無効・検索 |
| /books/evidence/[id] | 証憑詳細 |
| /settings/documents-policy | 証憑の規程 |
| POST /api/documents/prepare | 重複の判定と送信先の発行 |
| POST /api/documents/complete | 送信済みファイルの検証と登録 |
| PUT /api/documents/upload | ローカル保存の受け口 |
| GET /api/documents/[id]/file | ファイル本体 |
| GET /api/documents/index.csv | 索引簿 |

旧 /documents の未処理タブは要対応へ転送し、tab=all / tab=voided と検索条件は帳簿 › 証憑へ移す。/documents/[id] は同じ ID の帳簿 › 証憑詳細へ転送する。証憑を預ける操作は＋ 記録するから開く。検索項目と条件は転送後も維持する。

## 3. 帳簿 › 証憑 `/books?tab=evidence`

### 3.1 アップロード

- PC（768px 以上）: 一覧の上にドロップゾーン「ここにドロップ、または選ぶ」。画像・PDF・CSV、1 ファイル 20 MB まで、複数可。`<input type="file" multiple accept="image/*,.heic,.heif,application/pdf,.pdf,text/csv,.csv">`。
- スマホ（768px 未満）: PageHeader の操作に「撮影」（primary。`<input type="file" accept="image/*" capture="environment">`）と「選ぶ」（secondary。複数可）。ドロップゾーンは出さない。「＋」の Sheet では「証憑を撮影」と「写真を選ぶ」（`accept="image/*"`、複数可）を使い、`source` は順に `camera` と `upload`。預けた後の流れは [20 §10.5](20-reader-and-registry.md)。
- 流れ（client。`apps/web/lib/documents/upload-client.ts`）: ① `crypto.subtle.digest` で SHA-256 → ② `POST /api/documents/prepare` → 重複なら送信せず「保存済みのファイルと同じ」として既存を開く導線 → ③ 送信先へ `PUT`（GCS の署名付き URL、またはローカルの受け口）→ ④ `POST /api/documents/complete` → ⑤ 証憑一覧では 1 件なら詳細へ移動し、複数なら一覧を更新する。「＋」と要対応からは Sheet で結果を示し、主ボタン「続けて撮る」から撮影を続けられるようにする。閉じると元の一覧を更新する。
- 進捗は一覧の上の小さな表（ファイル名 ・ 状態: 計算中 / 送信中 / 登録中 / 保存済み / 保存済みのファイルと同じ / エラー（理由））。終わったら失敗と重複の行だけ残す。
- `source` は「撮影」からは `camera`、それ以外は `upload`。`kind` の初期値は CSV → `statement`、それ以外 → `receipt`（詳細で変える）。

### 3.2 帳簿の一覧と検索

- 一覧は表とサムネイルで切り替える。取引年月日・金額の範囲、取引先、キーワードを両表示と索引簿で共用し、条件は AND とする。
- 状態のチップはすべて・未記録・明細待ち・記録済み・無効。読み取り中は未記録に含め、読み取りのタグを表示する。種類は既存の証憑の種類と同じ。スマホでは取引年月日を出し、その他の項目を「条件」に畳む。各絞り込みの件数は、もう一方の絞り込みと検索条件を反映する。
- 並びは取引年月日・保存日時の降順、日付のないものは先頭。検索・絞り込みは URL に保持し、両表示共通で 50 件ずつページ送りする。
- チェックボックスで選んだ証憑を原本の ZIP でダウンロードできる。ページ内をすべて選んだ後は、同じ検索条件の全件を選べる。書き出しと同じ索引 CSV とファイル名を使い、対象と実行者を監査ログに記録する。

### 3.3 表・サムネイル・保存期限

- 表は取引年月日、種類、取引先、金額、状態、保存期限を表示する。表の行とサムネイルから原本・状態・保存期限を Sheet で確認し、記録または詳細へ進む。閉じると一覧の条件と選択を保つ。サムネイルは 320px で 2 列、1280px で 4 列以上。画像・PDF の最初のページを別の縮小画像として作り、原本と SHA-256 はそのまま保管する。縮小できない形式はファイル名と種類を表示する。
- 表と詳細の保存期限は、取引年月日を含む事業年度の申告期限の翌日から 7 年（税務上の欠損金がある期は 10 年）の最終日。管理者が証憑の規程で期ごとの申告期限と欠損の有無を設定する。未設定の期は通常の申告期限と 10 年を用いた目安を表示する。取引年月日または該当する期がないときは「未確定」とする。期限は表示のみに使う。

## 4. 詳細 `/books/evidence/[id]`

- PageHeader: 題名はファイル名（なければ種別）、meta に「領収書 · 2026/11/07 10:12 に owner が保存 · 撮影」。戻るは一覧へ。
- 状態の帯（該当するものだけ）: 「無効（2026/11/08 · 理由: …）」。「差し替え済み → （新しいファイル名）」（リンク）。差し替え後の側には「（元のファイル名）の差し替え」（リンク）。
- 自動読み取りが待機中または処理中のときは状態を帯で示し、完了または失敗に変わるまで詳細を定期更新する。終端状態になったら更新を止め、提案または手動での復旧案内を表示する。
- 配置: PC は 2 列（左にプレビュー、右 380px に項目と操作）。スマホは縦（プレビューは高さ 50vh まで）。
- プレビュー: 画像は `<img>`、PDF は `<iframe>`、それ以外（HEIC・CSV）は「この形式はプレビューできません」。下に「ファイルを開く」（新しいタブ。`/api/documents/[id]/file`）、大きさ、形式を表示する。SHA-256 と証憑 ID は「保存・読み取り情報」に畳み、監査・検索に必要な値を残す。
- 項目（一覧の中の直接編集と同じ部品。blur / Enter で保存、右上に 保存中 / 保存済み / エラー）: 種別（select）、取引年月日（date）、金額（`MoneyInput`。0 以上）、取引先（select: 有効な取引先＋「その他（名前を入力）」）、取引先名（「その他」のときだけ。文字）、登録番号（T + 13 桁。形式と検査用数字を検証）、メモ。無効の証憑は読み取り専用で、帯に「無効にした証憑は変えられません。正しいファイルは新しい証憑として保存します」（無効の証憑は差し替えられない）。
- 紐づけ: 「取込 · 架空カード · 2026/11/01 – 2026/11/30 · 12 件」（`/imports/[id]` へのリンク。取込の CSV のとき。外せない）、「仕訳 No. 12 · 2026/11/05 · クラウドサービス利用料 · 1,650」（`/books/transactions/[id]` へのリンク）、「明細 架空カード · 2026/11/07 · AMAZON · 3,980」、「請求書 INV-2026-0001」。各行に「外す」（ConfirmDialog。理由なし）。
- 要対応で明細と一緒に候補表示する条件・日付の意味は [15 §2](15-statements.md) に統一する。証憑の取引年月日と明細の取引日を比べ、決済日・引落日は別扱いにする。候補を確定するのは利用者で、自動で紐づけない。
- 詳細の候補一覧には通常候補と参考候補を分けて表示する。名称差や ±3 日を超える日付差は、差分が見える形で優先度を下げる。「明細をすべて見る」から期間外の明細や手数料・合算・分割がある明細も人が選べる。
- 金額が空のとき（撮ったばかりの領収書）: 候補「近い日付の未処理の明細」として、取引年月日 ±7 日（空なら保存日の 7 日前〜翌日）の未処理の明細を金額を問わず日付の近い順に 10 件出す（仕訳は出さない）。見出しの下に「金額を入れると、同じ金額の明細と取引に絞り込めます」。紐づけると日付・金額が明細から埋まる。これで「カメラのタブ → 撮影 → 紐づける」の 3 操作で明細に結べる（受け入れ条件）。
- 紐づけると、証憑の取引年月日・金額・取引先が空なら相手から埋める（明細: 日付と |金額|、振込人名があれば取引先名。仕訳: 日付と借方合計、行の取引先が 1 つならその取引先）。埋めた項目は `document.update` として別に監査ログに残る。
- 「この証憑から取引を登録」（secondary。無効の証憑には出さない）: `/record?type=expense` に証憑 ID を渡す。保存済みの証憑項目を読み取り提案より優先し、保存済みの値がない項目には、初期選択できる読み取り値（取引年月日・金額・取引先・メモ）を渡す。取引先は登録済みなら ID、未登録なら候補名を表示し、登録は自動で行わない。単一税率の推定税区分と登録番号の有無も手がかりとして渡す。利用者が収入・支出フォームで内容を確認・編集して取引を登録する。
- 証憑から登録した取引は、同じトランザクション内で仕訳・証憑の紐づけ・証憑の取引年月日・金額・取引先・メモを確定する。取引の値を証憑に反映し、変更があれば `document.update`、紐づけは `document.link` として監査ログに残す。読み取り自体は証憑項目や帳簿を変更しない。明細から計上する確認画面は既存の `ExpenseReview` を使う。
- 「無効にする」（ghost・文字色 danger）→ ConfirmDialog（`variant: "danger"`）: 理由（必須・200 字）。「紐づけは残り、検索にも理由つきで出ます。ファイルは消えません」。ボタンは「無効にする」。終わったら同じページに留まり帯が出る。
- 「差し替える」→ ダイアログ: 理由（必須）とファイル（1 つ）。送信の流れは §3.1 と同じで、`complete` に `supersedesId` と `reason` を渡す。新しい証憑は元の項目（種別・取引年月日・金額・取引先・登録番号・メモ）と紐づけを引き継ぎ、元は「差し替え: 理由」で無効になる。終わったら新しい証憑へ移動。
- 履歴: この証憑の監査ログ（保存 / 変更 / 紐づけ / 紐づけを外す / 無効）を日時順に。列: 日時 ・ 操作 ・ 実行者 ・ 理由。行を開くと before / after（整形した JSON、`<details>`）。

### 4.1 証憑を分ける

預ける時点では 1 ファイルを 1 件で保存する。読み取りの際に複数のレシート候補を検知した場合は、要対応 › 記録に元の証憑 1 件として案内する。未記録の写真・PDF は詳細の「分ける」からも開ける。写真は枠を移動・調整し、PDF はページの縮小画像を見ながら分ける位置を選ぶ。候補がなければ分割位置を選択しない。「分けない」で案内を閉じ、1 件のまま進める。

分割前に件数を確認する。分割は元の原本・SHA-256 を保持し、子ごとに分割後のファイルと SHA-256 を記録する。子から元の詳細へ移動でき、分割元は保管一覧・検索・要対応の集計と、同じ取引や重複の判定候補から外す。子の登録をまとめて確定し、元の取得経路を引き継いで読み取りと要対応に渡す。有効な子がすべてなくなると、元が一覧・検索・紐づけ・記録・分割の対象に戻る。無効な子の履歴は保管する。選んだ証憑の ZIP、証憑一式、受け渡しパッケージは同じ条件で有効な分割の構成を収録する。

### 4.2 仮置きと取り消し

対象は、画面から預けた写真（`source` が `camera` / `upload`、形式が `image/jpeg` / `image/heic` / `image/heif`）。紙の原本を保管する前提の、帳簿づけの補助になる写真に限る（[03 §3.4](03-compliance.md)）。差し替え・メールの原本・メールに添えるだけのファイルは対象にしない。

`document.staging` で状態を持つ。

| 値 | 意味 | 写真の場所 | 次の状態 |
| --- | --- | --- | --- |
| `staged` | 仮置き。まだ使っていない | 仮置き | `keeping` / `discarding` |
| `keeping` | 使った。保管へ写している | 仮置き（写した後は両方） | null |
| `discarding` | 取り消した。写真を消している | 仮置き | null |
| null | 保管済み、または取り消しの完了 | 保管（取り消しは なし） | 変わらない |

- **使ったとき**: 仕訳・明細・請求の紐づけ、取込、請求書・領収書の PDF、支払依頼、立替の申請と明細、明細待ち、契約、メール、証憑どうしの差し替え・分割・関連づけ、支払の計上。どれも、行を足した時点でトリガーが `staged` を `keeping` に変える。取り消した証憑を使おうとすると拒否する。読み取りの費用の記録（`external_api_usage`）は使ったことにしない。
- **保管へ写す**: 5 分ごとの tick が `keeping` を順に処理する。仮置きを読んで `sha256` を確かめ、保管用へ同じキーで書き、書いたものを読み直して `sha256` を確かめ、仮置きを消し、状態を null にする。最後の更新と同じトランザクションで `document.keep` を監査ログに残す（その時点の項目すべて。actor は `system`）。どこで止まっても次の回で続ける。`sha256` が合わないときは何も消さず、ジョブの失敗として知らせる。
- **読む**: 保管用、仮置きの順に探す。呼ぶ側は場所を知らなくてよい。ブラウザで開くとき、仮置きの写真は署名付き URL へ飛ばさず、サーバーが中身を返す（URL を開く前に保管へ移ると、開けなくなるため）。
- **登録前に取り消す**: `staged` だけ。行をロックし、1 つのトランザクションで `status = voided`、`void_reason = 登録前に取り消し`、`discarded_at`、`staging = discarding` にして、ファイル名・縮小画像・取引年月日・金額・取引先・登録番号・読み取り結果・先方の番号・分割の候補・メモを null にする。監査ログ `document.discard` には ID・日時・操作した人だけを残す。コミットの後に写真を消し、できなければ tick がやり直す。
- 取り消した証憑は、一覧・検索・件数・要対応・索引簿・証憑一式・受け渡しパッケージに出さない。詳細とファイルは 404。同じ写真をもう一度預けられる。
- 読み取りの最中に取り消したときは、結果を捨て、費用だけを記録する。
- **仮置きの間に書かないもの**: `document` の監査ログは、変わった項目の名前だけを残し、値を入れない。日次エクスポートは内容の列を null にする。受け渡しパッケージには入れない。
- DB の守り: `staging` は表のとおりにだけ変わる。null から仮置きには戻せない。`discarded_at` のある行は内容の列がすべて null（CHECK）で、`staging` を null にする以外の変更を拒否する。
- 画面: 預けた後の表示、経費の記録（証憑から開いたとき）、証憑の詳細に「取り消す」を置く。確認は 1 回で、「写真と読み取った内容を消します。元に戻せません。紙の原本がないときは消さずに、証憑の詳細の「無効にする」で残してください。」とし、ボタンは「写真を消す」。理由は聞かない。詳細には「無効にする」も残す（選ぶと保管に切り替わる）。
- **登録した後に取り消す**: 証憑の詳細に「取引と証憑を取り消す」を置く。取引の詳細では「取消」の確認に「この取引の証憑も無効にする」を足す（最初は選ばない）。手入力の仕訳 1 件、またはまだ照合していない明細待ち 1 件と、証憑 1 件だけが対になっているときに出す。仕訳の取消（明細待ちはその取消）と証憑の無効を 1 つのトランザクションで行う。反対仕訳の日付は [11](11-transactions.md) の取消と同じ。理由の初期値は「間違えて登録した」。複数の証憑、明細からの登録、支払予定、立替の申請、固定資産、領収書を発行した取引には出さず、いまの取消と無効を使う。
- 無効の証憑は「すべて」に出さず、「無効」に出す。索引簿の CSV には、いまと同じく理由つきで入れる。

### 4.3 タイムスタンプ

紙の書類を撮った写真に総務大臣認定のタイムスタンプを付け、返ってきた証明書を自分で検証して残す。**既定はオフ**で、オフのときは送信も受け取りの判定も要対応もない（画面の欄は、付いたことのある証憑にだけ出る）。オンにしても紙の原本は保管する（[03 §3.4](03-compliance.md)、[決定](../decisions/2026-12-26-receipt-timestamp.md)）。

**設定**: `NIHO_FINANCE_TIMESTAMP_ADDRESS`（サービスの送信先）と `NIHO_FINANCE_TIMESTAMP_FROM`（この日から後に預けた写真を対象にする）の両方があるとオンになる。月の件数の上限は `NIHO_FINANCE_TIMESTAMP_MONTHLY_LIMIT`（既定 5）。

**対象**: 次のすべてに当たる証憑。

- `source` が `camera` / `upload`、形式が `image/jpeg` / `image/heic` / `image/heif`、種別が領収書か受取請求書
- 保管済み（`staging` が null）で、無効でなく、メールに添えるだけのファイルでない
- 経費の記録に使った（登録済みの仕訳か明細への紐づけ、取り消していない立替の申請、取り消していない明細待ち、支払の計上のどれか）
- `NIHO_FINANCE_TIMESTAMP_FROM` の日（JST）より前に預けたものではない

**依頼**: 5 分ごとのジョブ `evidence-staging` が、写真を保管へ写した後に、古い順に送る。1 通に写真 1 枚。送信は[通知と同じ SMTP](06-architecture.md)で、件名は「タイムスタンプの依頼」、ファイル名は `receipt-<預けた日>.<拡張子>`（内部の ID と元のファイル名は渡さない）。

**同じ写真を二度送らない守り**

- 送る前に 1 つのトランザクション（全体で 1 本の advisory lock）で `document_timestamp` に `sending` の行を作る。結果が分からない・受取待ち・確認済み・確認できない行がある写真には、自動では作らない。
- 直近 31 日の依頼（`sending` / `sent` / `unknown` / `verified` / `rejected`）が上限に達したら送らない。サービスの枠は加入日を起点にした 1 か月ごとなので、31 日の窓で数えれば超えない。
- SMTP に渡す前の失敗と、サーバーが明示して断ったもの（`failed`）は数えず、次の回で送り直す。3 回続けて失敗した写真は自動では送らない。
- 届いたか分からないもの（`unknown`。送信中に止まった `sending` も同じ）は、自動では送り直さない。

**受け取り**: 返信は証憑メールの受信（§11）に届く。次のどちらかに当たるメールは証明書の受け取りとして扱い、**証憑にも経費の候補にもしない**。

- 送信元がサービスのアドレス（案内だけで証明書がないメールは、何も残さず受け取りを終える）
- 添付の PDF に文書タイムスタンプがあり、中の 1 つが証憑の写真と同じ SHA-256（人が手で転送した場合）

**検証**（`apps/web/lib/timestamp/verify.ts`。外へ接続しない）

1. PDF の署名が `ETSI.RFC3161` の 1 つだけで、`ByteRange` が署名値を除くファイル全体を覆う
2. タイムスタンプトークンの署名が正しく、`messageImprint` がその範囲のハッシュと一致する
3. 署名した証明書が、リポジトリに置く認定事業者の認証局（中間と根）に連なり、用途が時刻認証で、付与した時刻に有効で、事業者名が許可の一覧にある
4. PDF に埋め込まれたファイルの SHA-256 が証憑と同じ

すべて通れば `verified`。写真は分かるが 1〜3 が通らないときは `rejected` にして理由を残す。失効の情報（CRL / OCSP）は確かめない。

**保管**: 証明書の PDF は保管用の場所へ `documents/timestamp/<sha256>.pdf` で書き、`document_timestamp` に付与した時刻・事業者・証明書の有効期限・確認した時刻とともに残す。行は削除しない（アプリのロールに DELETE を与えない）。依頼・送信の結果・確認は監査ログ `document.timestamp_request` / `document.timestamp_send` / `document.timestamp_verify` に残す。日次エクスポートに含める。

**画面**: 経理担当者以上の証憑の詳細に「タイムスタンプ」の欄を置く。状態（依頼待ち / 受取待ち / 確認済み / 証明書が届いていません / 依頼が届いたか分かりません / 依頼を送れませんでした / 確認できません）、付与日時、確認日時、有効期限、事業者、「証明書を開く」「もう一度確認する」。届いていない・送れなかった・確認できないときは「もう一度依頼する」（今月の枠を 1 件使うと確認してから）。欄の下に「紙の原本は引き続き保管してください」と出す。

**要対応**（記録）: 依頼から 24 時間たっても証明書がない / 届いたか分からない / 確認できない / 3 回続けて送れない写真を 1 件ずつ、枠がなくて待っている写真は 1 行にまとめて件数を出す。

**持たないもの**: 期間を指定した一括検証、入力期限の管理、撮影画像の大きさの見直し（いまは長辺 1,800px に縮める）、再タイムスタンプ、失効の確認、証憑の書き出し（一括ダウンロード・受け渡しパッケージ）に証明書を含めること。

## 5. 設定 › 証憑の規程 `/settings/documents-policy`

- 上: 状態「未制定（施行日を入れて保存すると制定済みになります）」または「制定済み · 施行日 2026/11/10 · 版 2026-10」。フォーム: 施行日（必須）、管理責任者（既定は代表者）、処理責任者（既定は管理責任者と同じ）。「保存」で `Company` の列に保存し、監査ログ `records_policy.save`（before / after）。
- 下: 規程の全文に商号・責任者・施行日を埋めて表示する。文面の正は `apps/web/lib/documents/policy.ts`（`POLICY_VERSION`、条文の配列、`renderPolicyMarkdown(values)`）で、`docs/ops/electronic-records-policy.md` の本文と一致することを単体テストで確かめる。未入力は「（商号）」のまま出す。「印刷」（`window.print()`。印刷時はナビ・フォーム・ボタンを隠す）。
- 保存済みの版が `POLICY_VERSION` と違うときは「規程の文面が更新されています。読み直して施行日を入れ直してください」。
- 読み取りの利用状況: 今月の読み取り件数と実費、一件あたりの目安を表示する。費用は USD で示し、モデル名は出さない。
- 「この規程をシステムがどう支えるか」: 追記のみ（無効化・差し替え）・SHA-256・監査ログ・検索と索引簿、の 4 行と、要件対応表（`docs/ops/electronic-records-compliance.md`）へのリンク。

## 6. 保存層 `apps/web/lib/storage/`

- 保存先は環境変数で決める（`config.ts` の `documentStorageConfig`）: `NIHO_FINANCE_DOCUMENTS_BUCKET`（S8 の `scripts/deploy.sh` が Cloud Run に設定する）があれば `gcs`、なければ `local`。`NIHO_FINANCE_STORAGE=local | gcs` で明示もできる。`NIHO_FINANCE_ENV=prod` で `local` になるときは起動時でなく最初の利用時にエラー（本番でローカルディスクに保存しない）。
- 共通の型 `DocumentStorage`（`types.ts`）: `createUploadTarget({ key, mime, byteSize })`（ブラウザが PUT する先: `url` / `method` / `headers` / `expiresAt`）、`stat(key)`（`{ byteSize }` か `null`）、`read(key)`（全体。20 MB 上限）、`write(key, bytes, mime)`（サーバー側の保存。S4 の CSV、#16 の PDF、差し替え）、`fileResponse(key, { mime, filename })`（GCS は署名付き GET URL への 302、ローカルは本体の `Response`）。`getDocumentStorage()` が env から 1 つ選ぶ（プロセスで 1 つ）。
- キー（`keys.ts`）: `documents/<yyyy>/<mm>/<ulid>.<ext>`。yyyy/mm は保存時刻の JST、拡張子は MIME から。キーに元のファイル名を入れない。
- `local`（`local.ts`）: `NIHO_FINANCE_STORAGE_DIR`（既定 `<repo root>/tmp/documents`。`tmp/` は `.gitignore` 済み）。送信先は `PUT /api/documents/upload?key=…&mime=…&size=…&exp=…&sig=…`（`key` `mime` `size` `exp` の HMAC-SHA256。鍵は `NIHO_FINANCE_UPLOAD_SECRET`、未設定ならプロセスごとの乱数）。受け口は署名と期限を確かめ、`Content-Type` と大きさが一致する本体だけを書き、既にあるキーには書かない。
- `gcs`（`gcs.ts`）: `@google-cloud/storage`（apps/web の依存に足す）。バケットは `NIHO_FINANCE_DOCUMENTS_BUCKET`。認証は ADC（Cloud Run のサービスアカウント。署名は IAM の signBlob）。送信は V4 の署名付き PUT（15 分、`Content-Type` を固定）、閲覧は V4 の署名付き GET（10 分、`response-content-disposition` でファイル名）。
- S8 に渡すバケットの要件: バージョニング ON、削除保護（保持ポリシー 7 年・ロックしない）、均一なバケットレベルのアクセス、公開アクセスの防止。CORS: アプリの origin（Cloud Run の URL）から `PUT`、ヘッダー `Content-Type`、`maxAgeSeconds` 3600。サービスアカウントに `storage.objects.create` と `storage.objects.get`（削除と上書きの権限は与えない）、自身への `roles/iam.serviceAccountTokenCreator`（署名付き URL の signBlob）。ライフサイクルの削除は置かない。送信の途中で検証に失敗したオブジェクト（どの `Document` からも参照されない）は保持ポリシーの下で残るが、量は小さく、証憑一式の書き出し（S7）は `Document` から辿るので混ざらない。
- 受け付ける形式（`mime.ts`。純粋関数は `packages/ledger/src/documents.ts`）: `image/jpeg` `image/png` `image/webp` `image/heic` `image/heif` `application/pdf` `text/csv`。ブラウザの `type` が空か `application/octet-stream` / `text/plain` / `application/vnd.ms-excel` のときは拡張子から決める。`complete` では先頭バイトで形式を確かめる（JPEG `FF D8 FF`、PNG の署名、WEBP の `RIFF….WEBP`、HEIC / HEIF の `ftyp`、PDF の `%PDF`。CSV は UTF-8 か Shift_JIS として読めること）。合わなければ「ファイルの中身が形式と合いません」。

- 仮置き: `NIHO_FINANCE_EVIDENCE_STAGING_BUCKET` のバケット。保持ポリシー・バージョニング・ソフトデリートなし、公開アクセスの防止、均一なアクセス。サービスアカウントに作成・閲覧・削除を与える。送信先の署名には `x-goog-if-generation-match: 0` を含め、同じ URL で上書きできないようにする（CORS にもこのヘッダーを足す）。変数がなければ仮置きを使わず、保管用へ直接保存する。ローカルは `NIHO_FINANCE_STORAGE_DIR` の隣の `<名前>-staging` を使う。

## 7. API

- `POST /api/documents/prepare` `{ sha256, mime, byteSize, originalName, source }` → `{ kind: "duplicate", documentId }`（無効でない同じ SHA-256 がある）| `{ kind: "upload", key, url, method: "PUT", headers, mime, expiresAt }`（`mime` は正規化した形式。PUT の `Content-Type` と `complete` の `mime` に使う）。§4.2 の対象は仮置きの送信先を返す。形式・大きさ・ファイル名（200 字）の検査はここで行い、違反は 400。
- `POST /api/documents/complete` `{ key, sha256, mime, byteSize, originalName, source, kind?, supersedesId?, reason?, link?: { kind, id } }` → `{ documentId, duplicate }`。サーバーは `stat` で大きさ、`read` で SHA-256 と先頭バイトを確かめ（合わなければ 400。オブジェクトはそのまま）、`registerDocument`（`supersedesId` があれば `replaceDocument`、`link` があれば同じトランザクションで `linkDocument`）を呼ぶ。
- `GET /api/documents/[id]/file` → GCS は 302、ローカルと仮置きの写真（§4.2）は本体。`Cache-Control: private, no-store`、`Content-Disposition: inline; filename*=UTF-8''…`、`X-Content-Type-Options: nosniff`。無効の証憑も開ける。見つからなければ 404。
- `GET /api/documents/[id]/timestamp` → タイムスタンプの証明書（§4.3。経理担当者以上）。返し方は `…/file` と同じ。なければ 404。
- `GET /api/documents/index.csv?tab&from&to&amountMin&amountMax&partner&kind&q` → `text/csv; charset=utf-8`、先頭に BOM、CRLF。列: 証憑ID, 取引年月日, 取引金額, 取引先, 登録番号, 種別, 状態, 無効の理由, 仕訳番号（`第1期 No.12 / 第1期 No.15`）, 明細（`架空カード 2026/11/07 3,980 / …`）, ファイル名, 形式, SHA-256, 保存日時, 保存者, メモ。`tab` は `all` または `voided`。監査ログ `document.export`（after に条件と件数）。
- 同一オリジンの fetch だけを受ける: `POST` は `Content-Type: application/json` 以外を 415、`Sec-Fetch-Site: cross-site` を 403。認証は S8 の IAP（ローカルは無認証）。
- 失敗は `{ error: "利用者向けの文" }` と 4xx。想定外は 500 と汎用の文。

## 8. データと層

### 8.1 schema（列の追加だけ）

- `document`: `voided_at timestamptz?`、`void_reason text?`、`note text?`。CHECK `document_void_fields`: `("status" = 'voided') = ("voided_at" IS NOT NULL)` かつ `("status" <> 'voided' OR "void_reason" IS NOT NULL)`。`ledger_document_guard` を `CREATE OR REPLACE` で差し替え、`voided` から他の状態への変更と、いったん入った `voided_at` / `void_reason` / `supersedes_id` の書き換えを拒否する。
- `company`: `records_policy_effective_on date?`、`records_policy_manager text?`、`records_policy_operator text?`、`records_policy_version text?`。
- migration は PR の直前に main を取り込んでから作る（他レーンの migration より後の timestamp）。

### 8.2 `packages/ledger/src/documents.ts`（純粋）

- `DOCUMENT_KINDS` / `DOCUMENT_KIND_LABELS`（領収書 / 受領した請求書 / 発行した請求書の写し / 契約書 / 明細書 / その他）、`DOCUMENT_SOURCES` / `DOCUMENT_SOURCE_LABELS`（アップロード / 撮影 / メール / Stripe / 生成）、`DOCUMENT_STATUSES` / `DOCUMENT_STATUS_LABELS`（未紐づけ / 紐づけ済み / 無効）、`DOCUMENT_LINK_KINDS`（`journal_entry` / `wallet_transaction` / `invoice`）と `DOCUMENT_LINK_KIND_LABELS`（仕訳 / 明細 / 請求書）、`DOCUMENT_AUDIT_ACTION_LABELS`（§1 の action → 保存 / 変更 / 紐づけ / 紐づけを外す / 無効 / 索引簿の書き出し / 規程の保存）。
- `DOCUMENT_TABS` / `DOCUMENT_TAB_LABELS`（すべて / 無効）。要対応の作業対象は別の集計条件、`isUnsortedDocument({ txnDate, amount, partnerId, partnerName })`（未整理の定義）。
- `DOCUMENT_CANDIDATE_WINDOW_DAYS = 7`、`DOCUMENT_UNDATED_CANDIDATE_DAYS = 30`、`DOCUMENT_CANDIDATE_LIMIT = 10`、`DOCUMENT_MAX_BYTES = 20 * 1024 * 1024`、`ACCEPTED_DOCUMENT_MIMES`、`normalizeDocumentMime(type, filename)`（受け付けない形式は `null`。`image/jpg` や Android の CSV の別名も受ける）、`extensionForMime(mime)`、`isPreviewableMime(mime)`。
- `toCsv(rows)`（RFC 4180 の引用、CRLF、先頭 BOM。`=` `+` `-` `@` などで始まる文字のセルは式として解釈されないよう引用して `'` を付ける）、`DOCUMENT_INDEX_COLUMNS`、`documentIndexCells(row)`（1 行分のセル。取引金額は区切りなしの整数、保存日時は JST の `yyyy/mm/dd hh:mm:ss`）。
- テスト: ラベルの網羅、CSV の引用（カンマ・引用符・改行・先頭の `=`）、MIME の正規化と拡張子。

### 8.3 `packages/db/src/documents.ts`

関数はすべて `(db, input, { actor })` の形。入力は `schemas.ts` に足す Zod（`documentRegisterSchema`、`documentUpdateSchema`、`documentVoidSchema`、`documentReplaceSchema`、`documentLinkSchema`、`documentSearchSchema`、`recordsPolicySchema`）。規則に反すると `SettingsError`（利用者向けの文と `field`）。

| 関数 | 内容 |
| --- | --- |
| `registerDocument(db, input, { actor })` | 1 トランザクション。`pg_advisory_xact_lock(hashtext(sha256))` の下で無効でない同じ SHA-256 を探し、あれば `{ document, duplicate: true }`（何も書かない）。なければ行を作り `document.create`。戻り値は `DocumentDetail` |
| `findDocumentBySha256(db, sha256)` | 無効でない既存（`prepare` 用） |
| `updateDocument(db, input, { actor })` | 種別・取引年月日・金額（0 以上）・取引先 ID（存在と有効を確認。入ると取引先名は消す）・取引先名・登録番号・メモ。省略した項目は変えない。無効は拒否。変更がなければ書かない。`document.update`（before / after） |
| `voidDocument(db, { id, reason }, { actor })` | `status = voided`、`voidedAt`、`voidReason`。紐づけは残す。二重の無効化は拒否。`document.void`（reason） |
| `replaceDocument(db, { id, replacement, reason }, { actor })` | 1 トランザクション: 新しい行（`supersedesId = id`。元の項目を引き継ぎ、`replacement` にある項目はそれを優先）→ 紐づけを複製（それぞれ `document.link`）→ メール添付との関連も新しい証憑へ移し、メール原本の監査履歴に残す → 元を無効（理由「差し替え: …」）。元が無効なら拒否。同じ SHA-256 の重複判定は `registerDocument` と同じ。戻り値は新しい証憑 |
| `linkDocument(db, { kind, id, documentId }, { actor })` | 対象（仕訳 / 明細 / 請求書）の存在を確認し `DocumentLink` を作る。`unlinked` → `linked`。空の項目を相手から埋める（§4）。すでにあれば何もしない。無効は拒否。`document.link`（after: 対象の要約） |
| `unlinkDocument(db, { kind, id, documentId }, { actor })` | 行を消し、紐づけが 0 になったら `linked` → `unlinked`。`document.unlink`（before: 対象の要約） |
| `listDocumentLinks(db, { kind, id })` | 対象に紐づく証憑（無効も理由つきで）。`entries/[id]` と S5 の行が使う |
| `searchDocuments(db, filters, { page, pageSize = 50 })` | §3.2 の条件。`{ rows, total, page, pageSize }`。行: id・種別・取引年月日・金額・取引先名・ファイル名・形式・状態・無効の理由・紐づけの件数（仕訳 / 明細 / 請求書）・保存日時 |
| `countDocuments(db)` | 帳簿のタブ件数 `{ all, voided }`。要対応は action center の source data から集計する |
| `attachImportBatchDocument(db, { batchId, documentId }, { actor })` / `findImportBatchDocument(db, batchId)` | 取込の CSV を証憑にして `ImportBatch.documentId` を結び、`fileBytes` を空にする。証憑は紐づけ済みになり、空の日付は明細の最終日、空の取引先は口座名で埋める（`document.update`）。差し替えでは新しい証憑に移る |
| `getDocumentFile(db, id)` | `GET /api/documents/[id]/file` が使う保存先・形式・ファイル名（無効も） |
| `getDocumentDetail(db, id)` | 項目・取引先名・紐づけ（仕訳: 期・No.・日付・摘要・金額・状態。明細: 口座・日付・金額・摘要・状態。請求書: 番号）・差し替えの前後（id・ファイル名）・履歴（監査ログの at / actor / action / reason / before / after） |
| `findLinkCandidates(db, { documentId })` | §4 の候補 `{ basis: "amount" \| "date", walletTransactions, journalEntries }`。金額があれば同額（`amount`）、なければ近い日付の未処理の明細だけ（`date`）。すでに紐づく相手を除く |
| `loadDocumentIndex(db, filters)` / `exportDocumentIndex(db, filters, { actor })` | 索引簿の行（§7 の列。紐づく仕訳の `第n期 No.m`）。`export…` は `document.export` を監査ログに残す |
| `getRecordsPolicy(db)` / `saveRecordsPolicy(db, input, { actor })` | `Company` の 4 列。`records_policy.save` |

テスト（`test/documents.db.test.ts`。seed 済み DB）: 登録と重複、項目の変更と監査ログ、検索（日付の範囲・金額の範囲・取引先・2 項目の組み合わせ・種別・タブ・未整理の扱い）、無効化した証憑が「すべて」で理由つきで出ること・項目の変更が拒否されること・ファイルの列が変わらないこと、紐づけ（状態の遷移・冪等・外す・空の項目の補完・対象の不在）、候補（同額・±7 日・除外・金額が空）、差し替え（引き継ぎ・無効化・連鎖）、索引簿の行、規程の保存と監査ログ、ガード（`voided` から戻す更新と CHECK の拒否）。

### 8.4 `apps/web`

- `app/(app)/documents/{page.tsx, [id]/page.tsx, actions.ts, _components/*}`、`app/api/documents/{prepare,complete,upload,index.csv}/route.ts` と `app/api/documents/[id]/file/route.ts`、`lib/storage/{types,config,index,keys,local,gcs,mime,save}.ts`、`lib/documents/{upload-client.ts, api.ts, api-types.ts, policy.ts, import-evidence.ts}`（`api-types.ts` は client と共有する要求・応答の型だけ）、`app/(app)/settings/documents-policy/{page.tsx, actions.ts, policy-form.tsx}`。
- 書き込みは Server Actions（項目の変更・無効化・紐づけ・外す・規程の保存）と `complete`（登録・差し替え）。どちらも `@niho-finance/db` を通し、actor は `NIHO_FINANCE_ACTOR`。書いたら `revalidatePath("/", "layout")`。
- 単体テスト（`apps/web/test/`。vitest を足す）: ローカル保存（書き込み・stat・read・トークンの検証と期限・既存キーの拒否）、先頭バイトの判定、規程の文面と md の一致、キーの形。

## 9. 他レーンに渡すもの

- S4（#5）: S4 が先に入ったので S6 で結線した。CSV の取込（`importCsvAction`）の直後に `keepImportFileAsDocument`（`lib/documents/import-evidence.ts`: `saveBytesAsDocument` → `attachImportBatchDocument`）で明細書の証憑にし、`ImportBatch.fileBytes` を空にする。失敗しても取込は成り立ち、バイト列は `fileBytes` に残る。`file_bytes` の列は、本番で空になったのを確かめてから後の migration で落とす（expand → contract）。
- S5（#6）: `linkDocument` / `unlinkDocument` / `listDocumentLinks` / `findLinkCandidates`。明細からのアップロードは `Uploader`（`_components/uploader.tsx`）に `link={{ kind: "wallet_transaction", id }}` を渡すと `complete` で同時に紐づく。
- #16 請求: `registerDocument({ source: "generated", kind: "invoice_out" })` と `kind: "invoice"` の紐づけ。
- #18 読み取り: `updateDocument` と `Document.extraction`。詳細の項目の欄に「提案」を足す。
- S7（#8）: ホームの「要対応の要約」と書き出しの証憑一式（`buildDocumentsArchive` の `fetchFile` → `getDocumentStorage().read`）は S6 で結線済み。zip は今はメモリ上で作るので、年に数百件・1 件 1 MB を超える量になったら書き出しを分割するかストリームにする。

## 10. 文書

- `docs/ops/electronic-records-policy.md`: 事務処理規程の雛形（国税庁の「法人の例」に、このシステムの無効化・差し替え・監査ログ・要対応を当てはめたもの）。実物（商号と責任者を入れて制定したもの）は設定 › 証憑の規程 に保存し、印刷したものを非公開側に置く。
- `docs/ops/electronic-records-compliance.md`: 要件対応表（施行規則 → 機能 → 証跡）と、システム関係書類（概要書・仕様書・操作説明書・事務手続書類）の所在。
- `docs/ops/documents-operations.md`: 操作説明書（アップロード・整理・紐づけ・無効化・差し替え・索引簿・月次の手順）。
- `docs/ops/README.md`: 運用文書の索引。

## 11. 受け入れ条件

Issue #7 の条件に加えて:

- バケットを設定しない（ローカル保存の）状態で GCS なしに、アップロード → 要対応 → 証憑詳細 → 紐づけ → 索引簿の書き出しまで通る。
- 同じファイルを 2 回アップロードすると 2 回目は送信されず、既存の証憑が開く。
- 無効にした証憑が「無効」で理由つきで出て、項目は変えられず、ファイルは開ける。
- 候補の「紐づける」で証憑の空の項目が相手から埋まり、監査ログに `document.link` と `document.update` が残る。
- 320px で一覧・詳細・規程が操作でき、横スクロールが出ない。撮影ボタンの `<input>` に `capture` がある。
- `npm run check`、`test:db`、`next build` が通る。

## 10. 読み取り後の経費確認

本人の申請から選んだ写真も §4.2 に従う。本人の未使用の仮置きは要対応から外し、申請の保存・カードの提出で保管に移す。本人が確認して取り消せる。期限による自動削除は行わない。対象外の形式は従来どおり保管する。

会社のカードの領収書は提出者を要対応と確認に示す。日付・金額・内容・登録番号は提出値を優先し、種類の有効な科目と申請と同じ読み替えによる税区分を初期値にする。カード口座が一つなら選択する。取引先は領収書の読み取りを優先し、無ければ内容を使う。重複の候補がある証憑と 2 税率の証憑は、要対応からの一括の登録に含めず取引の画面で確認する。提出中の証憑は立替への転用、結合・分割、差し替えを拒む。無効化は履歴を保つ。

立替申請（#523 第 1 段）の登録番号は既存の形式・検査数字の検査だけを使う。「8% の金額を分ける」は同じ証憑、利用日、内容で軽減税率の明細を作り、申請内の合計を証憑の金額と照合する。証憑の金額が空なら明細の合計を記録し、承認で確かめる。この額は、証憑を別に直すまで明細の訂正に追従する。読み取った税率が一つのときと、同じ証憑の 8% の明細があるときは、このボタンを出さない。本人の明細は利用日、金額、内容、税率、登録番号を個別に保持し、後段の読み取り提案は空欄だけに入れられる形とする。

要対応で自動読み取りの準備中、処理中、失敗と提案の状態を確認する。証憑の詳細で原本と提案を確認し、取引年月日と金額が得られれば明細・仕訳の候補を探す。候補が複数ある場合は経理担当者が確認する。発生日が締め前の期間にある「明細待ち」は月次・決算の締め確認にも表示し、既存仕訳への紐づけ、支払済みとして発生日で記録、未決済として未払計上、または理由つきの非計上として解決する。締め済みの期間なら、締めを戻す手順を案内し、別の月へ自動で計上しない。

経理担当者が明細・科目・税区分を指定して「明細から計上する」を押した時点で、証憑項目、明細の登録、仕訳、証憑の紐づけをまとめて保存する。現在の証憑に紐づけ済みの未処理支出明細も、この確認フォームの選択肢に含める（候補一覧には二重に出さない）。登録済みの取引には原本を付ける。現金や役員立替などは既存の支出入力を使う。支払明細がまだ届かない証憑は「明細待ち」に置き、未払請求書は支払予定へ渡す。税区分は証憑の取引年月日に基づいて提案し、利用者が確認して確定する。

証憑と同じ金額で日付が 7 日以内の支出が登録済みで、その取引に証憑がないときは、同じ支払いの可能性が高い。要対応には「登録済みの取引の候補を確認」と出し、支払方法を選ぶ記録のボタンを出さない。証憑の詳細では候補からの紐づけを先に案内し、「取引を登録」は「…」のメニューに置く。別の支払いなら、メニューから登録できる。

## 11. メール転送

メール原本は添付を含めて追記保存する。読み取りは件名・本文・読み取れる添付をまとめて 1 通につき 1 回行う。容量・ページ数の上限を超える場合だけ添付ごとに読み取る。取引の書類ではないと確信できる添付は「ほかの添付」として原本に残し、証憑一覧・要対応・検索・月次確認から外す。不確かなものは証憑のまま確認に回す。「証憑にする」「メールの添付に戻す」は無効化と区別し、理由・操作者を監査する。既存のメール由来の証憑にも適用でき、複数を変更するときは対象を先に一覧で確認する。仕訳や明細に紐づく証憑は変更前に影響を確認する。

同じ取引の請求書と領収書は 1 件の候補にまとめ、記録時に両方を紐づける。支払済みの根拠がある場合は未払の登録を案内しない。同じ候補内の書類を重複と指摘しない。異なる取引は分ける。メール原本には件名・送信元・受信日時・本文と添付の扱いを表示する。

Google Workspace や Gmail から、領収書・支払いメールを受信用サブドメインの専用アドレスへ転送する。個人の受信箱に対する OAuth 権限をアプリに与えない。専用アドレスの発行・設定確認は管理者が行い、確認済みの転送元と専用の自動転送経路だけを受け付ける。

自動転送されたメールは、次のどれかに当たれば受け付ける。支払いのメールを黙って落とすより、余分に受け取って読み取りで「対象外」と分けるほうがよいので、判定は広くとる。

1. 件名に、領収書・レシート・請求書・明細・支払いの完了・返金などの語がある（英語の receipt・invoice・payment confirmation なども同じ）。
2. PDF・画像・CSV が付いていて、件名・本文・ファイル名のどれかに 1 の語がある。
3. 本文に 1 の語か注文の語（注文番号・ご注文合計・purchase など）と、金額がある。

銀行・カードの明細の添付（CSV・テキスト）が付いたメールは、入出金明細・口座明細などの語でも受け付ける。添付のないお知らせは、この語だけでは受け付けない。口座の明細だと分かった添付は証憑の受信箱に入れず、取込に渡す（[12 §1.7](12-imports.md)）。

自動転送元と同じドメインの差出人から届いたメールは受け付けない。お客様に出した領収書や返金の控えは同じ語を含むが、売上側の書類である。

支払いの失敗、支払方法の更新、発送、広告の件名は、2 のとおりファイルが付くときだけ受け付ける。手動の転送は、登録済みの送信元からなら件名を問わない。受け付けなかったときは、理由（送信元の認証・未登録の送信元・転送元の不一致・自社のドメイン・支払いの語なし など）と送信元のドメインを Worker のログに残す。件名・本文・アドレスはログに書かない。「メールで送る」には、最後に取り込んだ日時と送信元のドメインを出す。

Cloudflare Email Worker は受信側のメール認証結果と宛先を検証し、原データを非公開の中継バケットへ入れる。認証済みの内部ジョブが取り込み、変換していないメール原本と対象の添付を証憑保存庫に保存する。データと受付記録の確定後に中継データを削除する。転送先確認メールは証憑取込と異なる場所に置き、経費候補に含めない。タイムスタンプの証明書のメール（§4.3）は、Worker が `TIMESTAMP_SENDER` に一致する送信元を支払いの語の有無によらず受け付け、取り込みで証憑にせず処理する。

メール本文はプレーンテキストとして表示し、変換前のメール原本を保存する。HTML のメールは、画面に見える文字だけを取り出す（文字参照を戻し、隠し文字・空白・広告用の埋め草を除き、表の欄を空白で区切る）。テキスト部分に金額がなく HTML にあるときは、HTML の文字を使う。上限は 12,000 字。本文と読み取れる添付を同じ入力にし、請求・領収・原本待ち・督促・受取明細・対象外を判定する。添付内に同じ取引の請求書と領収書があるときは支払済みの領収を主とし、原本と添付を一緒に残す。本文が領収書ならメール自体を原本として扱う。読み取りが使えない場合は、本文で取引を確認して証憑の種別と項目を入力する。未登録のメールに添付がある場合は、添付ごとに記録する方法も選べる。原本が別途必要な請求・領収は、本文に取引年月日・金額・取引先があれば、その値で記録の確認に進める。原本待ちは原本を追加するまで、取引を記録した後も月次確認に出す。取得期限を読めた場合は表示し、近い期限を要対応にも出す。

リンクは送信元とリンク先のホスト名だけを文字で表示する。ホスト名が異なるときは「送信元と別のサイトです」と案内する。リンク先にはサーバーから接続しない。利用者が取得したファイルは同じメールに追加し、すでに記録があればその取引にも紐づける。

書類番号と参照番号を、採番者の有効な登録番号・正規化した名称・送信元ドメインの順で組み合わせる。番号の全角半角・空白・先頭の No. や # は照合時にそろえる。同じ採番者の番号または参照番号が一致した続便は既存の証憑に結び、仕訳は増やさない。請求書や領収書については、保存した金額か読み取り金額で一致を確認できないときや一致先が複数あるときは、利用者の確認に回す。番号に一致がなく、同じ発行者・金額で日付の近い証憑は候補として出し、利用者が選んで紐づける。督促だけ届いたときは要対応に残す。注文や発送の案内から取引を作らない。

発行者・宛名は読み取った名称と登録番号を会社設定とコードで照合する。自社発行の控えと受取・売上の明細は経費候補から外す。別法人宛ては要対応で確認し、利用者が会社の経費として明示した場合にだけ記録に使える。宛名なし・上様・個人名だけの場合はこの照合で止めない。メールの対象外判定・宛名の判断は無効化と別に扱い、操作者と理由を監査ログに残す。配送再試行は同じメールを参照し、記録されるまで仕訳を作らない。

メール原本は件名・送信元・受信日時・本文を表示し、添付を証憑とその他に分けて示す。本文はプレーンテキストで表示し、原本はダウンロードできる。メール原本の通常表示に証憑の入力欄を出さない。添付がなく読み取り結果もない場合は「本文から証憑を入力」を開いて手入力できる。

件名・本文・読み取れる添付をメール 1 通につき一度に読み取る。容量やページ数の上限を超えた場合は添付単位に切り替え、原本と再試行の手段を残す。確実に取引の書類ではない添付はメールに残し、判定が不確かなものは確認できる証憑として扱う。「証憑にする」「メールの添付に戻す」は理由と操作者を記録する。一括変更は対象一覧を表示して確認を受ける。

要対応は同じ取引の書類を 1 行にまとめる。領収書を優先し、支払済みなら請求書から未払を作らない。記録時は同じ取引の書類を紐づけ、同じ取引の書類同士は重複候補から除く。別の取引は行を分け、重複確認を維持する。証憑差し替え時はメールとの関連を引き継ぐ。リンクだけの支払案内は原本待ちとし、リンク先を自動取得しない。配送再試行では同じ原本または既存の添付を参照する。登録の最後は経理担当者が確認する。

### 先方番号

先方の書類番号、参照先の番号、採番者を読み取って保存する。項目から訂正でき、変更は監査ログに記録する。証憑の検索は先方番号と参照番号でも行える。再送の原本は保存し、記録済みの取引へ紐づける。
