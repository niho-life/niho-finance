# 12. 明細の取込（S4 の画面仕様）

[05 画面と体験](05-ui-ux.md) §2.2 の「明細」に明細を供給する側の仕様です。S4（Issue #5）で作る「取込」の画面、CSV パーサ、Stripe の同期、ジョブの認証と、そのデータ・層を定めます。取り込んだ明細の片付け（登録・振替・無視・ルール）は S5、取込ファイルの証憑としての保存は S6、銀行 API は v2（#17）で、ここでは範囲外です。外部連携の方針は [04](04-integrations.md)、明細のモデルは [01 §2](01-domain-model.md)、Stripe の仕訳の型は [02 §4.2](02-accounting-rules.md)。

## 1. 画面

### 1.1 取込 `/imports`

取込の入口。明細のファイルを入れる場所、口座ごとの状態、取込の履歴を 1 ページに置く。明細のファイルの入口はここだけにする。

- 先頭: ファイルを入れる場所（§1.2）。取り込める銀行・カード・その他の口座がなければ、代わりに「銀行・カードの口座がありません」と「口座を登録」を出す（現金や Stripe の口座だけの会社でも出す）。「口座を登録」は口座の追加を開き、追加すると取込に戻る。
- 中: 取込できる口座の表。対象は有効な銀行 / カード / Stripe / その他 / 現金の口座。NIHO アプリの接続と同期は §9。列は 名前（下に種類）・取込形式（自動判別 / 形式名 / 汎用 / Stripe 接続済み / 未接続）・取込の状況・操作。取込の状況は、CSV の口座では取り込んである最後の日（「12/31 まで」）か、足りない期間があれば代わりに「1/1〜1/31が未取込」（§1.6）。その下に最終取込（日時と「新規 n 件」）。操作は、CSV の口座が「明細のページ」（登録した URL を新しいタブで開く。未登録で足りない期間があるときは「ページを登録」→ 設定）と、足りない期間があるときの「取引なし」。Stripe が接続済みなら「同期」（その場で同期し、結果をトーストと履歴に出す）、未接続なら「接続する」（→ 設定）。各行の右端「設定」→ `/imports/wallets/<id>`。
- 下: 取込の履歴（新しい順 20 件）。列は 日時・口座・元（CSV / Stripe / 銀行 API / NIHO アプリ）・ファイル名（Stripe は期間）・新規 / 重複 / 失敗・状態（完了 / 失敗 / 取消済み）。失敗の行は理由を 1 行で添える。行 → `/imports/<batchId>`。
- 空状態（05 §3.1。題と説明）: 銀行・カードの口座がなければ先頭に上のとおり出し、口座が 1 つもなければ口座の表は出さない。履歴がなければ 題「まだ取込がありません」。

### 1.1.1 仕訳の引き継ぎ `/imports/journal`

設定 › ほかの会計ソフトからの引き継ぎ（[10 §3.2](10-settings-and-setup.md)）から入る。仕訳と複数の残高試算表、切替日、対応付け、照合、登録を同じ画面で進める。切替日には、選んだ仕訳のファイルの最後の日を入れる（最初の期の終了日まで。手で入れた日は変えない）。試算表の列を判別できない場合は列を選ぶ。仕訳にある取引先が帳簿に無いときは「取引先を作る」を既定で選び、登録と同時に作る（区分は「両方」。旧ソフトのファイルに顧客・仕入先の別は無い）。除外した行の名前と件数を残す。期首・借方・貸方・期末を円単位で比較し、差額または試算表なしの場合は理由を必須にする。試算表に補助科目の内訳があるときは、期首残高を補助科目（取引先）ごとにも比べる。複数の旧科目を 1 つの科目にまとめたときは、旧科目ごとの差額も示す。

最初の期の初日から切替日まで、未締めで、開始残高以外の有効な仕訳（設立の期は開始仕訳も含む）と、無視にしていない口座明細がないときだけ登録する（引き継ぐ仕訳と重なる明細は無視にするか、対象の CSV 取込を取り消す）。上限は 5,000 本。期をロックして帳簿の指紋とファイルを再検査し、科目、開始残高、引き継ぎ、仕訳、監査を一括で確定する。日付順、同日はファイル順に採番する。結果画面で照合と登録者を確認し、理由を添えて一括取消できる。

有効な引き継ぎの範囲内の取引日は明細の保存時に除外し、重複や失敗と別に件数を出す。無視にした明細は残せるが、未処理には戻せない。明細の保存は共有、引き継ぎは排他の専用ロックを、期のロックより先に取る。NIHO アプリの記録は後から日付を訂正できるため、NIHO アプリとの接続と仕訳の引き継ぎは併用できない。

### 1.2 明細のファイルを入れる（`/imports` の先頭）

口座を選ばず、確認もせずに、明細のファイルをまとめて入れられるようにする。人の判断が要るファイルだけを止める。`/imports/csv` は `/imports` へ転送する。

状態はクライアントに持ち、サーバーへはファイルを毎回送る（途中の状態をサーバーに置かない）。

#### 入れる

- 場所: ドロップするか、押して選ぶ。複数のファイルを一度に入れられる。受け付けるのは `.csv` / `.txt`（`text/csv` / `text/plain` / 空の MIME）、1 ファイル 10 MB・一度に 50 ファイルまで。取込の途中でも足せる。
- 順番: まず全ファイルを読んで（`inspectStatementFileAction`。書かない）期間を知り、期間の古い順に 1 つずつ取り込む（`intakeStatementFileAction`）。残高のつながりを前のファイルから確かめるため。
- 結果: ファイル（複数の口座が入ったファイルは口座）ごとに 1 行。

| 状態 | 出すもの | 操作 |
| --- | --- | --- |
| 取り込んだ | 口座・期間・新規 n 件（重複があれば重複 n 件） | 結果を開く（`/imports/<batchId>`） |
| 取込済み（同じファイル） | 口座・取り込んだ日 | 結果を開く |
| 口座を選ぶ | 理由・期間・件数（口座番号が分かる形式は「普通 ••••末尾 4 桁」） | 口座の select と「取り込む」 |
| 内容を確かめる | 口座と理由（例「残高がつながりません」「読めない行が 2 行あります」「列の対応を推定しました」） | 「内容を確かめる」→ 下のプレビュー |
| 読めない | 理由 | — |

- 1 件取り込むと形式・取込元の鍵・残高がそろうので、残っている「口座を選ぶ」「内容を確かめる」の行を期間の古い順にもう一度判別し、決まったものは取り込む。新しく決まるものがなくなるまで繰り返す。12 か月分を入れても、選ぶのは最初の 1 件で済む。
- 口座の select は、候補が 1 つか、直前に選んだ口座が候補にあれば、選んだ状態で出す（取り込むのは押してから）。口座番号の分かるファイルでは選んでおかない。残っているのは別の口座のファイルだから。
- 口座を選んで「取り込む」を押したときも、読めない行・警告・推定の列対応があれば取り込まずに「内容を確かめる」へ変える。
- 見出しから列を推定できないファイル（英語の見出し、見出しなし）も、3 列以上ある行が 2 行以上あれば「口座を選ぶ」に出す。口座を選ぶと「内容を確かめる」に進み、列を対応付ける。
- すべて終わったら、口座の表と履歴を読み直す。新規の明細があれば「未処理の明細を開く」（`/actions/statements`）を出す。
- 取込は 1 回ごとに `/imports/<batchId>` から取り消せる（§3.3）。

#### 口座の判別

`packages/db` の `statement-intake.ts` が決める。画面・ジョブ・メールの取込は同じ関数を使う。

1. 有効な銀行・カード・その他の口座を候補にする。形式の対象でない種類の口座は候補から除く。保存した取込形式と合わない口座は、自動では選ばない。
2. **取込元の鍵**（`ImportBatch.sourceKey`）を比べる。全銀形式は銀行・支店・種目・口座番号の SHA-256（`account:`）、ほかの形式は見出しの行の SHA-256（`layout:`。月によって変わる数字は除く）。取り消していない取込の鍵が別のものしかない口座も、自動では選ばない。口座番号そのものは保存しない。
3. 口座番号の鍵が同じ口座が 1 つなら、それに決める。2 つ以上あれば選んでもらう。
4. 残った候補のうち、中身がつながる口座が 1 つなら、それに決める。つながるとは次のどちらか。
   - 以前に入れたファイルの明細と 3 行以上が重なり、残高が食い違う行がない。銀行 API の明細との突き合わせ（日付と金額だけで結ぶ）は数えない。
   - 最初の行の前の残高が、口座の最新の残高と等しい（0 円どうしは数えない）。ほかの候補の残高も分かっていて等しくないときに限る。残高の分からない口座が残っていれば、偶然の一致かもしれないので選んでもらう。
5. 残った候補が 1 つで、見出しの鍵が同じなら、それに決める。
6. どれでもなければ口座を選んでもらう。見出しの鍵が同じ口座、種類の合う口座、自動では選ばない口座の順に並べる。銀行が見出しの並びや口座番号を変えることがあるので、選べなくはしない。

同じ銀行に口座が 2 つあり片方が未取込のときは 5 に当たらない（未取込の口座が候補に残る）ので、誤った口座へ自動で入れない。

#### 確認なしで取り込む条件

口座が 1〜5 で決まるか人が選んだうえで、次をすべて満たすこと。1 つでも欠ければ「内容を確かめる」。

- 形式が決まっている: 専用の形式と判別できたか、汎用で口座に保存した列対応を使った（推定ではない）。
- 読める明細が 1 行以上あり、読めない行がない。入出金の区分に未決がない。
- 全銀形式で、人が選んだ口座の前回までと口座番号が同じ（違えば「前回までと口座番号が違います」、読めなければ「口座番号を読めません」）。確かめて取り込めば、その番号も口座の鍵になる。取込を取り消せば鍵も消える。
- 警告がない（ファイル内の残高、前回の取込とのつながり、合計との一致）。

自動で取り込んだときも形式と列対応を口座に保存し、ルールの自動登録（§6.3）を通す。実行者は操作した人（ジョブでは `job`）。

#### 内容を確かめる

1 ファイルのプレビュー。ほかのファイルの結果は残し、「一覧に戻る」で戻る。口座は変えられる。

- 形式: 自動判別の結果を select に入れて出す（口座に取込形式が保存されていればそれを使い、判別はしない）。候補は形式の一覧（§3.1）と「汎用」。変えるたびにプレビューを取り直す。判別できない場合や汎用を選んだ場合は、保存した対応を優先し、なければ見出しから推定してプレビューを出す。摘要など必須の列が未決なら選択を待つ。
- 汎用の列対応: 先頭 20 行と、日付（年・月・日を別の列にもできる）・摘要・残高・相手・ヘッダ行の数・並びを表示する。金額の読み方は「符号付きの金額」「入金と出金が別の列」「金額と入出金の区分」から選ぶ。符号の反転は符号付きの金額に限る。
- 列の対応を推定したとき、口座がカードで、金額が 1 列・区分なし・合計が正なら、符号の反転を初めから入れる（利用額が正で書かれる明細）。
- 必須の列がそろって読めたら、件数と明細の表を先に出し、ファイルの先頭の行と列の対応は「列の対応を変える」に畳む。列の選択肢には見出しの行の名前を使う。「取り込む」は明細の表の上にも届く位置（画面の下端）に置く。
- 口座の選択肢の最後に「口座を追加」を置く。この画面の中で足し、選んだファイルを保ったままその口座で読み直す。
- 区分の値は最大 10 種を表示し、入金・出金・取り込まないを選ぶ。口座設定では語を直接入力する。区分の見落としを検出したら、区分として使うか、該当列を使わないかを選ぶ。
- 読み始めた行と全明細の件数・入金と出金の件数と合計・取り込まない件数を表示する。
- 数: 明細 n 行・失敗 n 行・取込済み n 行（DB にすでにある行）・期間（最初と最後の日付）・文字コード。ヘッダとトレーラがある形式は取引前後の残高。
- 明細の表（先頭 20 行）: 日付・摘要・相手・金額・残高。失敗行の表: 行番号・理由・元の行。警告（残高の連続性 §3.4）。
- 「この形式と列対応を口座に保存し、次回から使う」（既定 ON）。
- 同じファイル（SHA-256 が一致）が取込済みなら「このファイルは YYYY/MM/DD に取り込み済みです」と履歴へのリンクを出し、「取り込む」を無効にする。明細が 0 行のときも無効にする。
- 「取り込む」→ `importCsvAction` → 一覧に戻り、その行を「取り込んだ」にする。区分以外の失敗行があっても取り込める（失敗行は結果に残り、明細にはならない）。重複は数えるだけで、何も変えない。

### 1.3 取込の結果 `/imports/<batchId>`

- 概要: 口座・元（CSV / Stripe / 銀行 API / NIHO アプリ）・ファイル名（Stripe は取得した期間）・日時・新規 / 重複 / 失敗・状態。失敗した同期は理由を出す。
- 失敗行の表（行番号・理由・元の行）、警告の一覧。
- 導線: 新規の明細があれば「取り込んだ明細を開く」（この取込だけに絞った明細の一覧）。取消済みと新規 0 件では出さない。取込の画面へはヘッダの戻るリンクで帰る。

### 1.4 取込の設定 `/imports/wallets/<walletId>`

口座ごとの取込の設定。設定 › 口座 の口座そのもの（名前・科目・残高）はここでは変えない。

- 銀行・カード・その他: 取込形式（自動判別 / 各形式 / 汎用）。汎用のときは列対応（§1.2 と同じ入力。ファイルがないので列は番号で選ぶ）。「保存」。
- CSV の口座（銀行 API・NIHO アプリにつないでいないもの）: 「明細の取り寄せ」。明細をダウンロードするページの URL（任意。`https` だけ。ユーザー名・パスワードを含む URL は拒む。500 字まで）と、「取り込み忘れを要対応に出す」（既定 ON）。「取引なし」にした日があれば「12/31 まで取引なし」と「取り消す」。
- Stripe: 接続の欄に アカウント ID（`acct_` で始まる）と 鍵の名前（鍵を置いた環境変数の名前。鍵そのものは入れない・出さない。§4.1）。「保存」。接続済みなら 状態（最終同期・取得の起点〔カーソルの日付〕・直近の同期の結果）と「同期」「接続を外す」（確認ダイアログ。明細は残り、カーソルだけ消える）。
- 未接続の Stripe 口座は、ここで接続するまで同期できない。

### 1.5 導線

- 設定 › 口座（S2・共有）: 取込形式の列に形式名（銀行・カード・その他で未設定なら「自動判別」、Stripe は「Stripe 接続済み」/「未接続」、現金は「NIHO アプリ接続済み」/「NIHO アプリ未接続」、役員立替は「—」）を出し、`/imports/wallets/<id>` へリンクする。ヘッダの右に「明細の取込 ›」（→ `/imports`）。口座のシート末尾の「取込形式（CSV・Stripe の接続）は明細の取込で設定します」をリンクにする。
- スマホの「その他」（`/more`。S3）: 「明細の取込」の行を足す（日々の群の先頭。[10 §1](10-settings-and-setup.md)）。左ナビには足さない（取込は月 1 回の作業で、明細と設定から入る）。
- 明細（S5）: 「明細の取込」を `/imports` へ結ぶ。
- ホーム（S7）: やることに「取込の失敗」「残高の警告」を出す。

### 1.6 取り込み忘れ

`packages/db` の `statement-gaps.ts` が決める。要対応・`/imports` の表・月次確認は同じ関数を使う。結果は保存しない。

対象は、有効な銀行・カード・その他の口座のうち、取り消していない CSV の取込が 1 件以上あり、銀行 API・NIHO アプリにつないでおらず、「取り込み忘れを要対応に出す」がオンのもの。まだ取り込んだことのない口座は「はじめの手順」（[10 §3.1](10-settings-and-setup.md)）が案内する。

**どこまで取り込んだか**（銀行・その他）は、取込ごとに次の日を求め、その最大と「取引なし」にした日の遅いほう。

- 取込の期間の最後の日（`periodTo`）。
- 多くのファイルでは、これは最後の取引の日でしかない。取引のない月末を催促しないように、その月の末日と、取り込んだ日の前日の、早いほうまで取り込んだとみなす（最後の取引が 12/28 のファイルを 1/3 に入れたら 12/31 まで、12/29 に入れたら 12/28 まで）。形式によらず同じに扱う。
- どの場合も取り込んだ日より後にはしない。

**足りない期間**:

- 銀行・その他: 前月末まで取り込んでいなければ、次の日から前月末まで。
- カード: 締め日と明細の出る日が口座ごとに違うので、最後の利用日（と「取引なし」にした日の遅いほう）から 45 日を過ぎたら出す。終わりの日は出さず「12/14 より後」とする。

**取引なし**: 動きのない口座のために、画面に出した足りない期間の最後の日（カードは今日）を `Wallet.statementNoneThrough` に記録する。月が替わってから押しても、画面に出ていた期間より先は記録しない。明細は作らない。監査ログに残し、取込の設定から取り消せる。

出すところ:

- 要対応の「記録」に口座ごとに 1 件。題は口座名、補足は期間、状態は「明細の取り込み待ち」、操作は「明細を取り込む」（→ `/imports`）。
- `/imports` の口座の表（§1.1）。
- 月次確認（[05 §2](05-ui-ux.md)）の「記録」の確認に「明細の取り込み n 口座」。対象の月の末日（当月なら前月末）まで揃っていない口座を数える。

### 1.7 メールで届く明細

証憑メール（[13 §11](13-documents.md)）の CSV・テキストの添付のうち、口座の明細だと分かったものは領収書として読み取らず、「明細書」として保存して取り込む。

**明細とみなす条件**: 専用の形式（全銀・ドコモ・楽天カード）として読めるか、保存済みの列対応・見出しの並びが口座と合うもの。どれにも当たらない CSV（請求の内訳など）は証憑のまま扱う。明細とみなしたファイルには、明細のある口座の数を `Document.statementSections` に残す。すでに証憑にあるファイルと同じものが届いたときも残し、以後は取込として扱う。人が種類を「明細書」に変えただけの証憑は対象にしない。

明細だけが付いたメールの本文は読み取らない。明細と領収書の両方が付いていれば、領収書は今までどおり読み取る。

**操作なしで取り込む条件**は、§1.2 の「確認なしで取り込む条件」に加えて次のどちらか。

- 自動転送: 同じ差出人のアドレスから届いた明細を、人が「届いた明細の確認」から開いた画面でその口座に取り込んだことがある。そのとき画面に出ていた差出人のアドレスを取込（`ImportBatch.statementSender`）に残し、次からはこれと突き合わせる。初めての差出人は 1 度だけ画面で確かめる。メールの認証は差出人のドメインが本物であることしか示さないので、口座と差出人の組を人が 1 度認める。取り消した取込、操作なしで入った取込、同じファイルを銀行の画面から取って入れた取込は数えない。
- 手動の転送: 登録済みの送信元が送ったもの。転送された明細の差出人を認めたことにはしない。

1 つのファイルに複数の口座があるときは、全部の口座が条件を満たすときだけ取り込む。この期間の明細がない口座は飛ばす。

取り込まなかったものは要対応の「記録」に「届いた明細の確認」としてメールごとではなくファイルごとに 1 件出す。「内容を確かめる」で `/imports` を開くと、そのファイルを入れたときと同じ一覧（§1.2）が出る。差出人も出し、「取り込む」を押すまで何も入れない。明細のある口座を全部取り込むか、証憑を無効にすると消える。取込を取り消したときは要対応に戻る。

## 2. 共通の決まり

- 読みは Server Components、書きは Server Actions。入力は Zod で検証し、書き込みは `packages/db` の `imports.ts` / `stripe-links.ts` を通して監査ログを残す（[10 §2](10-settings-and-setup.md) と同じ）。
- 取込は仕訳を作らない。明細は `status = pending` で入れるだけ。取込後の処理（ルールの自動登録）は S5 が差し込み点（§6.3）に足す。
- 文言: 骨格は 取込 / 同期 / 取込形式 / 汎用 / 履歴 / 結果。CTA は 取り込む / 同期 / 保存 / 接続を外す。形式のキー（`gmo_aozora_zengin` など）や `txn_` の ID は見せず、形式名と日付・金額で示す。
- 想定内の失敗（読めないファイル、鍵がない、Stripe の API エラー）は throw せず結果に出す。区分以外の読めない行は取込を止めず、理由つきで結果に残す。
- 320px で ファイル選択・プレビューの数・「取り込む」・履歴 が欠けない。表はスマホで 2 段（日付と金額 / 摘要）。
- 金額は JPY の整数。Stripe の `amount` は最小単位で JPY は円そのもの。通貨が `jpy` でない balance transaction は失敗行にする。

## 3. CSV の取込

### 3.1 形式

形式ごとに 1 モジュール（`packages/importers/src/csv/formats/<key>.ts`）と、架空データのフィクスチャによるゴールデンテストを持つ。判別は先頭の数行（ヘッダ行やレコード区分）で行う。

| キー | 名前 | 対象 | 列（0 始まり） | 判別 | 備考 |
| --- | --- | --- | --- | --- | --- |
| `gmo_aozora_zengin` | 全銀形式（銀行の入出金明細） | 銀行 | 全銀協の入出金取引明細（種別コード 03）。CSV と固定長（1 レコード 200 バイト。改行はあってもなくてもよい）。レコード先頭の データ区分 で 1 ヘッダ / 2 データ / 8 トレーラ / 9 エンド。ヘッダ: 4・5 勘定日の自至, 6 銀行コード, 8 支店コード, 11 預金種目, 12 口座番号, 14 貸越区分, 16 取引前残高。データ: 1 照会番号, 2 勘定日（和暦 YYMMDD）, 3 起算日, 4 入払区分（1 入金 / 2 出金）, 5 取引区分（10 現金 / 11 振込 / 12 他店券入金 / 13 交換 / 14 振替 / 18 その他 / 19 訂正）, 6 取引金額, 13 振込依頼人コード, 14 振込依頼人名, 15 仕向銀行名, 16 仕向店名, 17 摘要内容, 18 EDI 情報。トレーラ: 1・2 入金件数・合計, 3・4 出金件数・合計, 5 貸越区分, 6 取引後残高 | 最初の行のデータ区分が `1`、種別コードが `03` で、データかトレーラの行がある | 金額の符号は入払区分、残高はヘッダの取引前残高から行ごとに積み、トレーラの取引後残高と一致を確かめる。残高を出さない銀行（空白）では積まず、警告もしない。摘要は 摘要内容（空なら取引区分の名前）、相手は振込依頼人名、分類は取引区分の名前、起算日は valueDate。和暦は令和とみなす。1 ファイルに複数の口座があれば口座ごとに分けて取り込む。キーの名前は最初に対応した銀行に由来し、どの銀行にも使う |
| `docomo_smtb` | ドコモ SMTB ネット銀行（旧 住信 SBI ネット銀行） | 銀行 | `日付, 内容, 出金金額(円), 入金金額(円), 残高(円), メモ` | ヘッダ行がこの 6 列（空白と全角の違いは吸収） | 金額 = 入金 − 出金。摘要は内容、残高あり。並びは自動判定 |
| `rakuten_card` | 楽天カード（e-NAVI） | カード | `利用日, 利用店名・商品名, 利用者, 支払方法, 利用金額, 手数料/利息, 支払総額, ◯月支払金額, ◯月繰越残高, 新規サイン` | ヘッダ行の先頭 5 列が一致（`◯月` は可変なので見ない） | 金額 = −利用金額（カード口座は負債。利用は口座から見て出金）。摘要は利用店名・商品名、分類は支払方法、残高なし。利用日が空の行は、合計と金額のない注記を読み飛ばし、店名と金額があれば失敗行にする |
| `generic` | 汎用 | 銀行 / カード / その他 | 列対応（`GenericCsvConfig`）で指定 | 専用形式の判別後に列を推定 | GMO あおぞら「当社 CSV」、三井住友カード、JCB など列が未確認の形式はこれで取り込み、実ファイルが揃ったら専用の形式を足す |

形式の一覧は `CSV_FORMATS` に並べ、画面の select と判別の順はこの配列の順。形式を足すときは モジュール・フィクスチャ・期待値 JSON・一覧への追加 の 4 点。

汎用は先頭 20 行で日付と金額・入出金・残高の見出しが揃う最初の行までを読み飛ばす。入金・出金の列は金額を確認する。入出金の区分は見出し、または 6 種以下の値に入金と出金の既定語が両方あることから推定する。

金額 1 列（入金だけ・出金だけの指定を含む）で、日付のある行の読める値がすべて非負なら、区分の候補を見落としていないか検査する。候補ごとに、区分の指定または該当列を使わない明示的な選択が必要。確定時に保存済みの対応も含めてサーバーで再検査する。

全銀形式の並びは、[GMO あおぞらネット銀行 法人口座ご利用ガイド](https://gmo-aozora.com/support/guide/business-account.pdf) 6 章、[三菱 UFJ 信託銀行 入出金明細照会［全銀］](https://www.tr.mufg.jp/houjin/mbd/manual/pdf/manual02.pdf)、[三井住友銀行 ファイル出力フォーマット](https://www.smbc.co.jp/hojin/eb/multiaccount/manual/resources/pdf/format.pdf) 21 の公開仕様で確かめた（2026-12-31）。固定長の桁数（半角 1・全角 2 で数える）:

- ヘッダ: 1, 2, 1, 6, 6, 6, 4, 15, 3, 15, 3, 1, 10, 40, 1, 1, 14, 71
- データ: 1, 8, 6, 6, 1, 2, 12, 12, 6, 6, 1, 7, 3, 10, 48, 15, 15, 20, 20, 1
- トレーラ: 1, 6, 13, 6, 13, 1, 14, 7, 139
- エンド: 1, 10, 5, 184

### 3.2 文字コードと表記のゆれ

- 文字コード: BOM を除き、UTF-8（`fatal`）で読めなければ Shift_JIS（`TextDecoder("shift_jis")`。cp932 の機種依存文字を含む）。どちらで読んだかをプレビューに出す。
- 明細取込の区切りは引用外のカンマ・タブ・セミコロンを先頭の空でない 20 行まで比べ、最も多くの行を分けるもの、同数なら数の多いものを選ぶ。それも同じならカンマ。
- CSV: RFC 4180（ダブルクォート、`""` のエスケープ、引用内の改行、CRLF / LF / CR）。末尾の空行は無視。依存を増やさず自前の小さなパーサで読む（[06 §2](06-architecture.md)）。
- 日付: `YYYY/MM/DD`、`YYYY-MM-DD`、`YYYY.MM.DD`、`YYYY年MM月DD日`、`YYYYMMDD`、`R8.11.2` / `令和8年11月2日` / `H31.4.30`（元号つき和暦）。全角数字は半角に。月日の 1 桁も可。全銀は従来どおり令和。汎用の `YYMMDD` と `YY/MM/DD`・`YY.MM.DD`・`YY-MM-DD` は 19 以上を西暦 20YY、18 以下を令和とする。2019 年より前を取り込まないため 2036 年まで重ならない。日付の見出しがなければ値から日付列を探す。金額・残高・番号の見出しは除き、数字だけの列より区切りのある日付を優先する。候補が 1 つに決まらなければ列を選んでもらう。末尾の合計行は列の推定にも使わない。
- 年・月・日の 3 列は年に西暦 4 桁または元号つきの年を使い、通常の日付と同じ検査を通す。
- 区分の語は NFKC で正規化し空白を除いて比較する。入金は正、出金は負にする。取り込まない語は件数だけを数える。日付のある行に、空・未分類・負の入金が 1 行でもあればファイル全体の確定を止める。日付の読めない行は区分を見ずに失敗行にし、確定は止めない。
- 金額: 3 桁区切りのカンマ、空白、`円` / `¥` / `＼`、全角数字、`+` を除き、負は `-` / `−` / `▲` / `△` / 括弧。小数は `.0` / `.00` だけ許す（JPY に小数はない）。空は「なし」。
- 文字列: 前後の空白を除く。摘要の全角・半角はそのまま残す（検索は S5）。

汎用とドコモ SMTB では、末尾に連続する日付のない行で、空白を除いたセルが合計・計・小計・総合計・総計のいずれかと一致すれば読み飛ばす。途中の行は失敗に残す。

### 3.3 行の識別と重複

CSV の取込結果から、未処理・無視だけの取込を理由任意で取り消せる。登録・照合の履歴（未処理に戻したものを含む）や証憑の紐づけがある明細は件数と一覧へのリンクを表示し、取込全体の取消を止める。取込と新規明細を同時に論理削除し、履歴と監査ログを残す。同期は対象外。

- `externalId` = `sha256("<txnDate>|<amount>|<descriptionRaw>|<counterpartyRaw>|<occurrence>")` の 16 進 64 桁。`occurrence` は同じファイルの中で (日付・金額・摘要・相手) が同じ行の、古い順の出現順（0 始まり）。残高は入れない（残高のない形式と汎用の列対応の違いで ID が変わらないように）。
- 取込と同期は期や口座のロックより先に引き継ぎの共有ロックを取り、重複判定から保存まで保持する。取消は同じロックを排他で取り、確定を待った取込は取消後の状態で判定する。
- 有効な取込と明細だけを重複判定に使う。重複は `(walletId, externalId)` の一意制約で弾き、「重複 n 件」として数える。同じファイルの再取込は SHA-256（`ImportBatch.fileSha256` の一意制約）で「取込済み」として止める。複数の口座が入ったファイルは、口座の順番を足したハッシュを口座ごとに持つ。銀行 API で取得した明細がある口座では、残りの行を API の明細と日付・金額で数えて突合し、同じものは重複に数える（19 §3.3）。
- 限界: 1 日の途中で切れたファイル（同日の一部の行しか含まない）を重ねて取り込むと、同日同額同摘要の行の出現順がずれて重複を見逃すことがある。月初〜月末など日の境界で出力する運用にする。

### 3.4 残高の連続性

残高のある形式（全銀・住信 SBI・汎用で残高列を選んだとき）は、取りこぼしと重複を残高で検知する。警告であり、取込は止めない。

- ファイルの中: 古い順に `前の行の残高 + 金額 = この行の残高`。崩れた行を「n 行目で残高がつながりません」と出す。
- 前回との接続（最初の行が重複のときは見ない）: 口座の最新の明細（日付が最も新しく、同日なら最後に取り込んだもの）の残高、それがなければ口座の「明細の残高」（`openingBalance` / `openingBalanceDate`。[10 §4.5](10-settings-and-setup.md)）を起点に、今回の最初の行とつながるかを見る。起点がなければ見ない。
- 全銀形式はトレーラの取引後残高と、ヘッダの取引前残高から積んだ残高の一致も見る。

### 3.5 失敗行

読めない行は `RowFailure`（行番号・理由・元の行）として `ImportBatch.failures` に残し、結果と履歴に出す。理由の例: 「日付が読めません」「金額が読めません」「列が足りません（n 列が要ります）」「通貨が円ではありません（usd）」。失敗行は明細にならない。全行が失敗なら取込を止める（取り込む行がない）。

## 4. Stripe の同期

### 4.1 接続

- Stripe の口座（`Wallet.kind = stripe`）は `StripeAccountLink` を 1 対 1 で持つ: `stripeAccountId`（`acct_` + 英数字。D4 の法人アカウントとその拠点アカウント）、`secretName`（鍵を置いた環境変数の名前。`NIHO_FINANCE_STRIPE_` で始まる大文字の英数字と `_`。ほかの秘密〔`DATABASE_URL` など〕を鍵として Stripe へ送らないため、この接頭辞以外は登録も読み出しもしない）、`syncCursor`、`lastSyncedAt`。アカウント ID は DB にだけ置く。
- 鍵の解決: `loadRootEnv()` の後に `process.env[secretName]`。ローカルは `.env`（コミットしない）、本番は Cloud Run の `--set-secrets` で Secret Manager の秘密を同名の環境変数に結ぶ（S8）。鍵の値はログ・監査ログ・画面に出さない。
- 鍵は読み取り専用の制限付きキー（`rk_`。Balance transactions の読み取り。あれば Payouts / Charges / Refunds / Disputes の読み取り。Disputes が無いと、チャージバックの回答の期限は出せない）。法人アカウント（D4）ができるまではテストモードの `rk_test_` を使う。本番の鍵は本番の環境にだけ置く。
- 請求書のカード決済（[18 §22](18-invoicing.md)）を使う口座だけ、支払いリンクの書き込みだけを許した 2 つ目の鍵の名前（`paymentSecretName`）を持つ。明細を読む鍵には書き込みを足さない。
- 明細を読む鍵は 1 アカウント 1 つ。`Stripe-Account` ヘッダーで連結アカウントを platform の鍵で読む方法は `createStripeBalanceTransactionSource` の `stripeAccount` で用意するだけで、画面には出さない（Organizations の組織キーは v2）。

### 4.2 取得

- `balance_transactions.list`（`limit: 100`、`created[gte]`、`starting_after` でページング、`has_more` が false になるまで）。既定の並びは新しい順。
- 取得の起点: カーソルがあればその `created` から 7 日戻した時刻（取りこぼしを重ねて拾う。重複は externalId で弾くので冪等）。カーソルがなければ口座の「明細の残高の日付」（JST 00:00）、それもなければ全期間。
- カーソル: 取得した中で最も新しい `created` と ID を JSON `{"created":<unix>,"id":"txn_…"}` で `syncCursor` に保存し、`lastSyncedAt` を更新する。失敗したときはどちらも変えない。
- `available_on` が未来（`status = pending`）のものも取り込み、`valueDate` に入れる（入金待ちを表す）。
- 1 回の同期 = 1 `ImportBatch`（`source = stripe`、`importer = stripe`、`periodFrom` / `periodTo` は取得した明細の日付の範囲）。新しい明細も新しい失敗もなければ `ImportBatch` は作らず、`lastSyncedAt` と監査ログだけ更新する（7 日の重ね読みで毎日「新規 0」の履歴が増えないように）。
- 失敗（通貨が円でないなど）は、カーソルより後に作られた取引の分だけ記録する。重ね読みした分は、最初に読んだ同期が記録済み。失敗行の「元の行」は 日付・金額と通貨・摘要。

### 4.3 変換

[04 §1.2](04-integrations.md) のとおり、1 件の balance transaction から 総額の行 と 手数料の行 を作る。分類は `type` ではなく `reporting_category`。

| 行 | externalId | amount | category | descriptionRaw | 条件 |
| --- | --- | --- | --- | --- | --- |
| 総額 | `<bt.id>` | `bt.amount` | `reporting_category` | 分類の名前（下表）＋ `bt.description` | `amount ≠ 0`、または手数料の行がないとき |
| 手数料 | `<bt.id>:fee` | `−bt.fee` | `fee` | 「手数料 · 」＋ 総額の行の摘要 | `bt.fee ≠ 0` |

- 日付: `txnDate` は `created` の JST の暦日、`occurredAt` は `created` の時刻（UTC の暦日はここから導く。Stripe の月次の適格請求書は UTC の月で締まる）、`valueDate` は `available_on` の JST の暦日。
- `raw` には balance transaction をそのまま（`source` は ID だけ）。手数料の行の `raw` は `{ balanceTransactionId, feeDetails }`。手数料の税抜と消費税額が `fee_details`（`type = tax`）で分かれて来る場合はそこに残り、S5 の仕訳生成が使う（分かれて来ない場合は税込の手数料から内税を計算する。[04 §1.3](04-integrations.md)）。
- `amount = 0` かつ `fee = 0` は読み飛ばす（結果にも数えない）。`currency ≠ jpy` は失敗行。
- 分類の名前: `charge` / `payment` 決済、`refund` / `payment_refund` 返金、`refund_failure` 返金の失敗、`dispute` チャージバック、`dispute_reversal` チャージバックの取消、`fee` 手数料、`payout` 入金（銀行へ）、`payout_reversal` 入金の戻り、`platform_earning` プラットフォーム手数料、`platform_earning_refund` プラットフォーム手数料の返金、`transfer` 振替、`transfer_reversal` 振替の取消、`topup` チャージ、`adjustment` 調整、`risk_reserved_funds` 留保、`other_adjustment` その他の調整。表にないものは `reporting_category` をそのまま出す。
- 2 アカウント（platform と拠点）は口座が別なので、`(walletId, externalId)` の一意性はアカウントをまたいで保たれる。

### 4.4 手動の同期とジョブ

- 手動: `/imports` と取込の設定の「同期」。Server Action `syncStripeAction(walletId)` が同期して結果（新規 / 重複 / 失敗、または理由）を返す。
- ジョブ: `POST /api/jobs/stripe-sync`。`verifyJobRequest`（§5）を通った要求だけ受け、接続済みの有効な Stripe 口座を順に同期し、`{ ok, wallets: [{ walletId, ok, importedCount, duplicateCount, failedCount, error }] }` を 200 で返す。認証に失敗したら 401 / 403。同期の失敗で 5xx を返さない（再試行の嵐を避ける。[06 §4](06-architecture.md)）。`GET` は 405。
- Cloud Scheduler は毎日 06:30 JST（S8 が作る。OIDC のサービスアカウントと audience は §5 の環境変数）。
- 同期の失敗（鍵がない、API の認証エラー、レート制限、通信エラー）は `ImportBatch.error` に理由を残し、`/imports` の履歴に「失敗」として出す。メールの通知は S8。

## 5. ジョブの認証 `apps/web/lib/jobs/auth.ts`

Cloud Scheduler の OIDC トークンと自社運用の合言葉を検証する。S8 の `backup-export` / `calendar-notify` と v2 のジョブも同じ関数を使う。

- `verifyJobRequest(request, options?)` → `{ ok: true, principal: string } | { ok: false, status: 401 | 403 | 503, reason: string }`。
- `Authorization: Bearer <JWT>` を取り、ヘッダの `alg = RS256` と `kid` から Google の JWKS（`https://www.googleapis.com/oauth2/v3/certs`。`Cache-Control: max-age` の間はキャッシュ、なければ 1 時間）で署名を検証する（`node:crypto` の `createPublicKey({ format: "jwk" })` と `verify`。依存は足さない）。
- 検証する claim: `iss` が `https://accounts.google.com` または `accounts.google.com`、`aud` が `NIHO_FINANCE_JOB_AUDIENCE` と一致、`exp` が現在（60 秒の猶予）より後、`iat` が現在 + 60 秒より前、`email` が `NIHO_FINANCE_JOB_SERVICE_ACCOUNT` と一致し `email_verified` が true。
- 環境変数が未設定なら 503（「ジョブの認証が設定されていません」）。ローカル（`NIHO_FINANCE_ENV ≠ prod`）では `NIHO_FINANCE_JOB_TOKEN` を Bearer に入れた要求も通す（手元で `curl` するため）。本番では Google の宛先とサービスアカウントが両方とも未設定の場合に限り、32 文字以上の合言葉を定数時間で照合する。
- テスト: テストの中で RSA の鍵対を作り、JWKS の取得を差し替えて 署名・aud・exp・email の各失敗を確かめる（`apps/web` に vitest を足す）。

## 6. データと層

### 6.1 列の追加（テーブルは足さない）

| テーブル | 列 | 内容 |
| --- | --- | --- |
| `wallet` | `importer_config jsonb?` | 汎用形式の列対応（`GenericCsvConfig`）。`importer` は既存（形式のキー、`stripe`、v2 は銀行 API のキー） |
| | `statement_url text?` | 明細をダウンロードするページ（§1.4） |
| | `statement_reminder boolean` | 取り込み忘れを要対応に出すか。既定 true |
| | `statement_none_through date?` | 「取引なし」を確かめた最後の日（§1.6） |
| `wallet_transaction` | `value_date date?` | 起算日（全銀）/ `available_on`（Stripe）の JST 暦日 |
| | `occurred_at timestamptz?` | 取引の時刻（Stripe の `created`）。CSV は null |
| | `category text?` | 元の分類（Stripe の `reporting_category`、全銀の取引区分の名前、カードの支払方法）。S5 のルールと入金照合が使う |
| | `raw jsonb?` | 元の行（CSV は文字列の配列、Stripe は balance transaction） |
| `import_batch` | `original_name text?` | 元のファイル名 |
| | `file_bytes bytea?` | 取り込んだファイルそのもの。S6 が証憑（`statement`）に移して `document_id` を結び、その後の migration でこの列を落とす（expand → contract）。電子取引データの保存対象（[03 §3.2](03-compliance.md)）を S6 まで失わないために持つ |
| | `source_key text?` | 取込元の鍵（§1.2）。`account:` か `layout:` と SHA-256。画面・監査ログには出さない |
| | `failures jsonb?` | `RowFailure[]` |
| | `warnings jsonb?` | `string[]`（残高の連続性など） |
| | `error text?` | 同期そのものが失敗した理由。null なら完了 |
| | `period_from date?` / `period_to date?` | 取り込んだ明細の日付の範囲 |

`ImportBatch.fileSha256` は CSV だけ持つ（Stripe は null。一意制約は null を数えない）。監査ログのスナップショットに `file_bytes` と `raw` は入れない。

### 6.2 `packages/importers`（純粋。DB を知らない）

```ts
export type ImportSource = "csv" | "stripe" | "api";

export interface WalletTransactionDraft {
  externalId: string;
  txnDate: CalendarDate;
  valueDate?: CalendarDate | null;
  occurredAt?: Date | null;
  amount: Money;                    // 符号付き。口座から見て入金が正
  descriptionRaw: string;
  counterpartyRaw?: string | null;
  balanceAfter?: Money | null;
  category?: string | null;
  raw?: unknown;                    // JSON にできる値
}

export interface RowFailure { rowNumber: number; reason: string; raw?: string[] }

export interface ParsedStatement {
  format: CsvFormatKey;
  rows: WalletTransactionDraft[];   // 古い順。externalId を付与済み
  failures: RowFailure[];
  ignoredCount?: number;
  directionError?: string;
  warnings: string[];
  openingBalance: Money | null;     // ヘッダ（全銀）
  closingBalance: Money | null;     // トレーラ（全銀）
  period: { from: CalendarDate; to: CalendarDate } | null;
}

export interface GenericCsvConfig {
  headerRows: number;               // 既定 1
  columns: {
    date: number; description: number;
    month?: number; day?: number; direction?: number;
    amount?: number;                // 符号付き（入金が正）
    deposit?: number; withdrawal?: number;
    balance?: number; counterparty?: number;
  };
  directionValues?: { deposit: string[]; withdrawal: string[]; ignore: string[] };
  ignoredDirectionColumns?: number[];
  invertSign?: boolean;             // 符号付きの列の正を出金として扱う
  order?: "asc" | "desc" | "auto";  // 既定 auto
}

export type CsvFormatKey = "gmo_aozora_zengin" | "docomo_smtb" | "rakuten_card" | "generic";
export interface CsvFormat {
  key: CsvFormatKey; label: string; walletKinds: readonly WalletKind[];
  detect(table: string[][]): boolean;                                   // generic は常に false
  parse(table: string[][], config: GenericCsvConfig | null): ParsedStatement; // externalId なし
}
export const CSV_FORMATS: readonly CsvFormat[];
export const CSV_FORMAT_LABELS: Readonly<Record<CsvFormatKey, string>>;
export function decodeCsvBytes(bytes: Uint8Array): { text: string; encoding: "utf-8" | "shift_jis" };
export function parseCsvTable(text: string): string[][];
export function detectCsvFormat(table: string[][]): CsvFormatKey | null;
export function parseStatement(input: { table: string[][]; format: CsvFormatKey; config?: GenericCsvConfig | null }): ParsedStatement;
export function checkBalanceContinuity(rows: readonly WalletTransactionDraft[], start: Money | null): string[];
export function sha256Hex(bytes: Uint8Array | string): string;
export function parseStatementDate(text: string): CalendarDate | null;   // §3.2 の表記
export function parseStatementAmount(text: string): Money | null;

// Stripe
export interface StripeBalanceTransaction { /* id, amount, fee, net, currency, created, available_on, reporting_category, type, description, status, source (ID), fee_details[] */ }
export interface BalanceTransactionPage { data: StripeBalanceTransaction[]; hasMore: boolean }
export interface BalanceTransactionSource {
  list(params: { createdGte?: number; startingAfter?: string; limit: number }): Promise<BalanceTransactionPage>;
}
export function createStripeBalanceTransactionSource(options: { apiKey: string; stripeAccount?: string | null }): BalanceTransactionSource; // 公式 SDK
export function fetchBalanceTransactions(source: BalanceTransactionSource, params: { createdGte?: number }): Promise<{ transactions: StripeBalanceTransaction[]; newest: { created: number; id: string } | null }>;
export function convertBalanceTransaction(bt: StripeBalanceTransaction, options?: { timeZone?: string }): { rows: WalletTransactionDraft[]; failure: RowFailure | null };
export const STRIPE_CATEGORY_LABELS: Readonly<Record<string, string>>;
export function parseSyncCursor(text: string | null): { created: number; id: string } | null;
```

- `parseStatement` が externalId の付与・古い順の並べ替え・ファイル内の残高の連続性（警告）を担う。形式モジュールは行の読み取りだけ。
- Stripe の取得は `BalanceTransactionSource` を差し替えられるようにし、テストはフィクスチャ（架空の 2 アカウント分）を返す source で行う。

### 6.3 `packages/db`（`imports.ts` / `statement-intake.ts` / `stripe-links.ts`）

```ts
// imports.ts
export interface ImportableWallet { id; name; kind; importer: string | null; importerConfig: GenericCsvConfig | null; stripe: { connected: boolean; lastSyncedAt: Date | null } | null; lastBatch: ImportBatchSummary | null }
export interface ImportBatchSummary { id; walletId; walletName; source; importer; originalName; periodFrom; periodTo; rowCount; importedCount; duplicateCount; failedCount; error; executedAt; executedBy }
export interface ImportBatchDetail extends ImportBatchSummary { failures: RowFailure[]; warnings: string[] }
export interface CsvImportPreview { walletId; fileName; fileSha256; byteSize; encoding; format: CsvFormatKey | null; detectedFormat: CsvFormatKey | null; config: GenericCsvConfig | null; table: string[][] /* 先頭 20 行 */; columnCount; rows: PreviewRow[] /* 先頭 20 行 */; rowCount; duplicateCount; failures; warnings; period; openingBalance; closingBalance; alreadyImported: { batchId; executedAt } | null }
export interface ImportOutcome { batchId: string | null; walletId; source; rowCount; importedCount; duplicateCount; failedCount; warnings: string[]; error: string | null }
/** 取込後の処理の差し込み点。S5 がルールの自動登録を渡す。同じトランザクションの中で呼ぶ */
export type AfterImportHook = (tx: Tx, batch: { id: string; walletId: string; source: ImportSource; transactionIds: string[] }, options: { actor: string }) => Promise<void>;
export interface ImportOptions { actor: string; afterImport?: AfterImportHook }

// statement-intake.ts（§1.2）。inspect は書かない。intake は判別と取込を 1 つのトランザクションで行う
export function inspectStatementFile(db, input: { fileName; bytes; walletId?; section? }): Promise<StatementInspection[]>;
export function intakeStatementFile(db, input: { fileName; bytes; walletId?; section }, options: ImportOptions): Promise<{ inspection: StatementInspection; outcome: ImportOutcome | null }>;

export function listImportableWallets(db): Promise<ImportableWallet[]>;
export function listImportBatches(db, options: { walletId?: string; limit?: number }): Promise<ImportBatchSummary[]>;
export function getImportBatch(db, id): Promise<ImportBatchDetail | null>;
export function updateWalletImporter(db, input: WalletImporterInput, options: { actor }): Promise<ImportableWallet>; // wallet.update_importer
export function previewCsvImport(db, input: CsvImportInput): Promise<CsvImportPreview>;                       // 書かない
export function importCsv(db, input: CsvImportInput & { rememberFormat: boolean }, options: ImportOptions): Promise<ImportOutcome>; // import_batch.import
export function insertWalletTransactions(tx, params: { walletId; importBatchId; drafts }): Promise<{ created: string[]; duplicateCount: number }>; // (walletId, externalId) で重複を数える
export function finishImportBatch(tx, batch, created: string[], options: ImportOptions): Promise<void>; // 差し込み点を呼ぶ唯一の場所

// stripe-links.ts
export function getStripeAccountLink(db, walletId): Promise<StripeAccountLinkSettings | null>;
export function saveStripeAccountLink(db, input: StripeAccountLinkInput, options: { actor }): Promise<StripeAccountLinkSettings>; // stripe_account_link.create / .update
export function removeStripeAccountLink(db, input: { walletId }, options: { actor }): Promise<void>;         // stripe_account_link.delete
export function resolveStripeApiKey(secretName: string, env?: NodeJS.ProcessEnv): string | null;
export function syncStripeWallet(db, input: { walletId: string; now?: Date }, options: ImportOptions & { source?: BalanceTransactionSource }): Promise<ImportOutcome>; // import_batch.sync。失敗は error に
export function syncAllStripeWallets(db, options: ImportOptions): Promise<ImportOutcome[]>;
```

- `CsvImportInput` は `{ walletId, fileName, bytes: Uint8Array, format?: CsvFormatKey | null, config?: GenericCsvConfig | null }`。入力の Zod スキーマ（`walletImporterInputSchema`・`genericCsvConfigSchema`・`stripeAccountLinkInputSchema`・`csvImportInputSchema`）は `schemas.ts` に追記する。
- `importCsv` は 1 トランザクションで ImportBatch の作成（`fileSha256` の一意制約で取込済みを弾く）→ 明細の挿入（`createMany` + `skipDuplicates`。重複は挿入前の照会で数える）→ `rememberFormat` なら口座の `importer` / `importerConfig` の保存 → `finishImportBatch`（差し込み点）→ 監査ログ。
- `syncStripeWallet` は 接続と鍵の解決 → 取得 → 変換 → 挿入 → カーソルの更新 を行い、取得や鍵の失敗は `ImportBatch`（`error` 入り）を記録して `{ error }` で返す（throw しない）。
- 監査ログの action: `import_batch.import`、`import_batch.sync`、`wallet.update_importer`、`stripe_account_link.create` / `update` / `delete`。`after` のスナップショットに `fileBytes` と鍵は入れない。
- 依存: `db` が `importers` に依存する（取込の変換と判別のため）。`importers` は `db` を知らない。`apps/web` の `transpilePackages` に `@niho-finance/importers` を足し、Server Actions の `bodySizeLimit` を 10 MB にする。

### 6.4 環境変数

| 変数 | 用途 |
| --- | --- |
| （`secretName` が指す名前。例 `NIHO_FINANCE_STRIPE_KEY_PLATFORM`） | Stripe の制限付きキー。ローカルは `.env`、本番は Secret Manager から結ぶ |
| `NIHO_FINANCE_JOB_AUDIENCE` | OIDC トークンの `aud`（Cloud Scheduler に設定した値。ジョブの URL） |
| `NIHO_FINANCE_JOB_SERVICE_ACCOUNT` | Cloud Scheduler が使うサービスアカウントのメール |
| `NIHO_FINANCE_JOB_TOKEN` | Bearer。本番では Google の設定が両方無いときだけ 32 文字以上で使える |

`.env.example` にコメントつきで並べる（値は書かない）。

## 7. 受け入れ条件

Issue #5 の条件に加えて:

- 各形式のゴールデンテストが通り、同じ CSV の再取込は「取込済み」で止まり（新規 0）、重なる期間の別ファイルは重複 n 件・新規 m 件になる。
- Stripe の架空フィクスチャ（2 アカウント）から、総額・手数料・入金が別行の明細になり、同じフィクスチャの再同期で新規 0 件。
- 2 つの口座の 3 か月分を順不同で一度に入れると、口座を選ばずに期間の古い順で取り込まれる。初めての口座は 1 件目だけ口座を選び、残りはそのまま取り込まれる。
- 残高がつながらない・読めない行がある・列対応が推定のファイルは「内容を確かめる」で止まり、明細は増えない。
- 複数の口座が入った全銀のファイルは口座ごとに取り込まれ、もう一度入れると両方「取込済み」になる。
- 汎用 CSV の列対応を口座に保存すると、次回は判別なしにその対応でプレビューが出る。
- 失敗行が行番号・理由・元の行つきで結果と履歴に出る。
- 残高がつながらないファイルでも、プレビューで確かめれば警告つきで取り込める。
- `/api/jobs/stripe-sync` はトークンなし・署名が違う・`aud` が違う・期限切れ・別のメール のそれぞれで拒み、正しいトークンで 200。
- 320px で取込の各画面が操作できる。書き込みはすべて監査ログに残る。

## 8. 引き渡し

- S5（#6）: `finishImportBatch` の `afterImport` にルールの自動登録を渡す。`category` と `valueDate` を入金照合（payout と銀行の入金）と推定に使う。明細のヘッダに「CSV 取込」「Stripe 同期」の導線を足す。
- S6（#7）: `ImportBatch.fileBytes` / `fileSha256` / `originalName` を証憑（`statement`）にして `documentId` を結び、`file_bytes` を落とす。→ 結線済み（S6 の PR #27）: CSV の取込の直後に証憑にして `fileBytes` を空にする。列を落とすのは、本番で全件が空になったのを確かめた後の migration。
- S7（#8）: ホームのやることに取込の失敗と残高の警告、口座カードに最終取込。
- S8（#9）: Cloud Scheduler（06:30 JST、OIDC）、Secret Manager の鍵、失敗のメール。`verifyJobRequest` を他のジョブでも使う。
- v2 #17（銀行 API）: 同じ `WalletTransactionDraft` と `insertWalletTransactions` を `source = api` で使う。


## 9. NIHO アプリの同期

接続先と audience が揃う環境で口座・取込・ルールに表示する。未設定時は取込一覧から未接続の現金口座を除き、接続済み口座と区分キーのあるルールは編集できる。

- 口座ごとの取込設定で、現金口座または PayPay 用の「その他」口座に拠点を結ぶ。1 拠点につき決済手段ごとに 1 口座。設定画面では入力と接続状態を表示する。保存済みの拠点 ID を画面・監査ログに返さない。
- 取込画面の「同期」と、毎日 06:00 JST の `POST /api/jobs/niho-app-sync` で実行する。ジョブへの認証は §5。送信側は実行サービスアカウントの Google ID トークンを NIHO アプリの API audience に対して発行する。エンドポイントと audience は実行環境で設定し、鍵は保存しない。
- 拠点ごとに、不透明なカーソルで連携元が固定した変更範囲を読む。全件を保存したページの継続カーソルまたはチェックポイントを保存し、失敗したら最後に保存した位置から再開する。連携元が取引日で対象外を除いた空ページも進める。記録 ID と版で古いものや再送を区別する。認証・通信・変換・証憑検証に失敗したページは取込履歴に残し、失敗ページを越えてカーソルを進めない。同期の失敗はジョブで HTTP 200 と結果を返す。
- 売上と返金は下記の単位で集計する。現金・PayPay の手入力収支は対応する口座に JPY の符号付き明細として取り込む。新規明細は未処理で登録し、同期時は仕訳を作らない。口座の紐付けが必要な取引に設定がないときは失敗として扱う。振込など別の経路で取込済みの資金移動はこの同期の対象外とする。
- アプリの区分キーを「ルール」の完全一致条件に使える。取引先・税区分も推定に使い、口座またはルールで直営拠点のセグメントを設定する。売上の返金は売上と仮受消費税を減額する。「ルールを適用」で未処理の明細を登録する。
- 未処理の明細は版が進んだら置き換え、取消は無視にする。登録・振替の明細は元の版と仕訳を保持し、「訂正あり」として元の仕訳への導線と取引の新しい内容を表示する。明細から作った仕訳は、候補を確認してから反対仕訳と新仕訳を一緒に登録する。新仕訳の科目・税区分はルールから取得する。締めた日は最初の登録可能日を使い、取消の場合は反対仕訳だけを登録する。振替・照合済みの場合は元の仕訳へ案内する。
- 証憑は取引と同じスコープで原本を読み、SHA-256 とファイル形式を検証して保管する。同じハッシュは既存の証憑を使い、対象明細に紐づける。
- Stripe の区分・税区分は、Stripe の charge / payment intent / invoice ID で総額行に突き合わせ、返金は refund ID で照合する。Stripe の分類と金額を保持する。Stripe 明細に charge ID だけがある場合は同じ charge ID で照合できる。アプリの税区分が未確認か、登録ルールと異なる売上・返金は未処理に残し、明細画面で確認する。

### 売上の集計と精算

- 拠点と受取方法ごとに、現金は日本時間の日別、PayPay は日本時間の月別、予約サイトはサイト別の利用月で集計する。日別はその日、月別は月末を売上明細の日付とする。集計内ではアプリの区分と税区分ごとに売上と返金の符号付き額をまとめる。支出と手入力の売上以外の収入、Stripe は従来どおり個別に処理する。
- 連携元で同じ記録 ID の版が進むと、取引日・受取方法が変わる場合も含め、旧版の寄与を取り消して新版を反映する。元の取引日・区分・金額・版・証憑を帳簿側の内訳から確認できるようにし、登録に使った内訳は仕訳とともに受け渡しパッケージに含める。
- 未処理なら最新版の合計に置き換える。登録済みの開いている期間は、確認後に反対仕訳と新仕訳を一緒に記帳する。締めた期間は既存の仕訳を保持し、最初の登録可能日に区分・税区分ごとの差額明細を出す。切替時に登録済みの個別明細は集計で重複計上しない。
- PayPay は既存の口座、予約サイトはサイト別の精算口座に税込総額を入れる。銀行の入金から精算口座への振替を確認する際に、どの利用月の精算かを明示して紐づける。複数の振込に分かれる場合も、利用者が確認した精算完了まで残額を未入金として扱う。
- 精算が完了した月の税込総額と紐づけ済みの振込合計の正の差額を支払手数料の候補にする。未割当の入金、予約サイトの速報、振込額が税込総額を上回る場合は手数料の候補にしない。候補から登録するときは証憑と税区分を確認する。

### 9.1 連携元の契約

- 認証先のオリジンと audience は配備時に指定する。変更は拠点別の \`changes\` を取得し、連携元の \`nextCursor\` と \`checkpoint\` を未解釈のまま扱う。連携元の設定変更で拒否された場合は、対象と開始日を確認し、口座設定で接続を作り直す。
- 手入力収支、売上、返金、Stripe 照合用の識別子を取得する。取消と連携開始日より前への移動は、既存明細の取消として扱う。Stripe の金額と手数料は Stripe 明細から取得する。
- 予約サイトの連携では、サイト、利用月、速報・確定の区別、手数料控除前の税込額を受け取る。区分未設定の PayPay 入金も売上の内訳に含める。連携元で照合・除外された行は取消の版を受け取る。連携元の契約は niho-coliving/niho-app#22885 と揃える。
- 証憑は同一オリジンの拠点別エンドポイントから原本 ID で読み、変更ページで受け取ったサイズと SHA-256 を検証する。

### 9.2 銀行・カード明細との照合

- 振込の記録と「その他」の手入力収支は、連携の記録と証憑を保存し、銀行・カードの明細に照合する。「その他」で届く決済売上は振込・カードの手入力収支と区別する。
- 金額と入出金の向きが一致し、取引日の前後 7 日以内の候補を未処理明細に表示する。振込の記録は銀行明細に提示する。候補を選ぶと、区分・税区分をルールへ渡し、証憑を明細に紐づける。1 件の連携記録を紐づけられる明細は 1 件。候補数にかかわらず利用者の選択で紐づける。
- 紐づけた版が変わったときは「訂正あり」を表示し、銀行・カードの金額と仕訳を維持する。未処理明細で候補を選び直すか紐づけを外す。処理済みの明細は既存の訂正手順で未処理に戻してから見直す。

## 10. 旧帳簿の移行

仕訳と残高試算表を読み、対応付け・変換・照合までを純粋関数で行う。行番号は見出しを含む CSV のレコード順で 1 始まり、列番号は 0 始まり。失敗または未対応が一つでもあればファイル全体を登録対象から外す。

- 弥生形式は [14 §11.2](14-reports.md) の 25 列を識別フラグで束ねる。見出し形式は伝票番号と日付の組で束ね、番号が空なら行ごとに扱う（番号を毎月振り直すソフトがあるため、同じ番号でも日付が違えば別の伝票）。負の金額は貸借を入れ替える。
- ファイルの SHA-256 は元のバイト列から得る。伝票の指紋は正規化した日付・貸借別の行（科目・補助・金額・税区分・摘要）と伝票摘要から得る。同じ指紋の出現順を 1 から数え、全件を保持する。
- freee 会計は、仕訳帳の「CSVテンプレートでエクスポート › freee汎用形式」と、試算表の「CSV・PDFエクスポート」（貸借対照表と損益計算書の 2 ファイル）を読む。どちらも既定の設定のまま書き出したものを、列を選ばずに読む。
  - 仕訳は「借方決算書表示名」と「仕訳ID」の列で freee と判別し、列の名前の対応表で読む。仕訳番号が空の行は仕訳ID で束ねる。補助科目名は、同じ行の取引先か品目の写しなので読まない。
  - 伝票の摘要は、借方備考・貸方備考・取引内容のうち最初に値のあるもの。行の摘要には、伝票の摘要と違う備考と、品目・メモを残す。
  - 経過措置の仕入の税額は、控除できる額だけが入る（税込 2,200 円・控除 70% なら 140 円）。「決算整理仕訳」は `1` か `0`。相手の無い側は空欄になる。
  - 「CSV・PDFエクスポート」の「（新）CSV」について、freee の画面は経過措置の税区分を出力できないと注意しているが、実物には「課対仕入（控70）10%」が出る。経過措置の税区分が 1 件も無いファイルだけ、一般課税の期では登録を止めて「freee汎用形式」を案内する。
  - 試算表は 1 行目が表題、2 行目が見出し。科目の列の見出しは空欄、期首は「2026年-期首」、期末は「2027年-03月31日」の形。「有価証券」のような金額の無い見出しの行と、「有価証券 計」のような行は組になる（この見方は科目の列の見出しが空欄の表だけ）。
- マネーフォワード クラウド会計の仕訳帳は、見出し形式として読む。経過措置は税区分ではなく「借方インボイス」「貸方インボイス」の列（Plus は「インボイス経過措置」）の「70%控除」などで表すので、税区分の名前につなげて「課税仕入 10% 70%控除」として扱う。空欄は適格。「MF仕訳タイプ」の列で判別し、この形式だけ、税額の 0 を未記入とみなし、「決算整理仕訳」の列に `0`・`false` 以外の文字があれば決算整理仕訳とする（公式の手引きは、税額に 0 か空欄を、決算整理仕訳に任意の文字を求めている）。
- 伝票の摘要が空なら、取引先の名前（2 件以上は「ほか」を付ける）、無ければ借方と貸方の最初の科目の名前を摘要にする。
- 「諸口」「複合」は、税額・補助科目・部門・取引先を持たず、同じ伝票の中で貸借が打ち消し合うときだけ外す。試算表では、期首と期末が 0 円で借方と貸方が等しい行を合計行と同じに扱う。
- 科目と補助科目の組、部門、税区分を対応付ける。税区分の「返」（課税売返・課対仕返）は、反対側に立つ同じ区分として読む。返還を取り消す仕訳では通常の側に立つので、側は検査しない。候補は名前の一致を優先し、別名は一意の場合だけ提案する。税額は [02 §3](02-accounting-rules.md) に従い、会計期間と科目を含む台帳の検証を通す。
- 試算表は先頭 20 行から見出しを探す。前月繰越は期首に使えない。複数の表を合わせ、合計・段階利益の行、見出しの行と組になる「計」の行、すべて 0 円の行、補助科目の内訳がある科目の親の行（内訳の合計と等しいとき。違うときは失敗）を除いて旧科目別に借方・貸方・期末を照合する。表題が「損益計算書」の表は、期首の列が無ければ 0 円とする。期首は対応先の科目別に集計して開始残高と比べる。残高は通常側を正とし、差は帳簿側から旧表を引く。片側だけに動きのある科目も差異とする（期首残高だけで動きの無い科目は差異にしない）。税込の行から作る消費税行は、仮払・仮受消費税に対応付けた旧科目の名前で照合する。税区分別の金額と税額は表示用の集計とする。
