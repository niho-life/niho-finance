# freee との差分: Codex のセッションの分担と指示文

従業員 10 人までの会社で運用できる水準（マルチテナントなし）に、2027-01-15 前後までに実装して本番へ反映するための分担です。全体の計画は Epic #217、Issue ごとの中身は [freee-gap.md](freee-gap.md) と [freee-gap-mock.html](freee-gap-mock.html) にあります。

## セッションの数

- 推奨は 5 つ（組 A〜E に 1 つずつ）。組は、同じファイル・同じ Prisma のモデルに触る Issue をまとめたもので、組どうしは触る領域が重ならない。
- 4 つにすると、どこかの 2 組を 1 つのセッションが順に進めることになり、組 D（9 件が直列）と同じくらい長い列がもう 1 本できる。
- 6 つにするなら、組 B から C1・C2・E4（証憑と監査ログ）を分ける。それ以上に分けると同じファイルに触るセッションができ、衝突と確認の手間が増える。

## 着手の前に（UI/UX のレビュー）

- 全 53 件（Epic と子 Issue）に UI/UX のレビューがコメントで付いている。組をまたぐ全体の指摘は #217。各セッションは着手の前に、担当の Issue のレビューと #217 の全体のレビューを読む。
- モックや本文とレビューが食い違うときは、レビューを優先する。モックは作り直していない。主な食い違い: 資金繰り・資金計画・予実は 1 つの画面「資金繰り」の見方の切替にまとめる／固定資産の正は 月次・決算 › 固定資産 で、帳簿の側はリンクだけ／本人の画面は 4 つまで、承認と入社の入力はナビに足さない／承認の画面は 1 つで、承認者に仕訳を見せない。承認経路の画面と通知の受け取りの設定は作らない／給与の中は 従業員・毎月・年次 の 3 つ／用語は 経費の種類・申請する・承認者・申請の状態 にそろえる。
- オーナーの判断が要る Issue（#214・#222・#226・#239）は、判断が出るまで着手しない。#222 は全体で最初に終える Issue なので、判断を早く出すほど組 C・D・E が早く進む。

## 最初に終える Issue

- #221 S0 規模の前提（設計書と決定。組 D）。組 C の G1、組 E の J2、組 D の残りがこれを待つ。半日で PR にし、最初に merge する。
- #222 H4 個人情報の持ち方（オーナーの判断のあと、暗号化の部品。組 D）。組 C の F1、組 E の J1 が待つ。
- #224 H3 従業員の役割と本人の画面（組 D）。組 D の I2・I3、組 E の J1 の後半・J5・J6、組 B の E2 が待つ。
- 組 A と組 B は、何も待たずにすぐ着手できる。

## 組と順番

| 組 | セッション | 担当（組の中の順。**太字**は欠かせない） | 主な領域 | Prisma のモデル |
| --- | --- | --- | --- | --- |
| A 報告 | 1 | **#194 A1** → #195 A2 → #196 A3 → #198 B1 → #199 B2 → #239 B4 → #200 B3 → #197 A4 → #226 H2 | `packages/reports/src/{trial-balance,monthly,general-ledger,segments,cashflow-forecast,aging（新）,budget（新）}.ts`、`packages/reports/src/exports/**`、`apps/web/app/(app)/reports/**`、`packages/db/src/{reports-query,recurring,aging-query（新）,budgets（新）}.ts` ほか | Account（資金繰りの区分の列だけ）、Budget（新）、SegmentAllocation（新）、CashPlan（新。B4）、CashPlanLine（新。B4） |
| B 証憑・固定資産・取引の記録・点検 | 2 | **#201 C1** → **#203 D1** → **#204 D2** → **#205 E1** → #208 E4 → #202 C2 → #209 E5 → #207 E3 → #206 E2 | `apps/web/app/(app)/documents/**`、`apps/web/app/(app)/entries/**`、`apps/web/app/(app)/closing/**`（固定資産・月次確認）、`apps/web/app/(app)/statements/**`（E3 だけ） ほか | Document、FixedAsset、ReviewCheck（新）、RuleSuggestionDismissal（新）、Comment（新。E2） |
| C 取引先・支払・申告 | 3 | **#214 G1** → **#210 F1** → **#212 F3** → **#238 F5** → #230 I4 → #211 F2 → #215 G2 | `apps/web/app/(app)/settings/partners/**`、`apps/web/app/(app)/settings/fiscal-years/**`、`apps/web/app/(app)/payables/**`、`packages/db/src/{payables,settings,transfer-batches（新）,payment-requests（新）}.ts` ほか | Partner、Payable、PaymentRequest（新）、TransferBatch（新）、FiscalYear（G2 の判定の列だけ）、ServiceContract（新。F5） |
| D 人・権限・申請 | 4 | **#221 S0** → **#222 H4** → **#223 H1** → **#224 H3** → **#225 H5** → **#227 I1** → **#228 I2** → **#229 I3** → #213 F4 | `docs/design/00・01・05・06・08・09・23`（S0・H 系）、`apps/web/lib/{authz,actor}.ts`、`apps/web/proxy.ts`、`apps/web/components/app-shell/nav-items.ts` ほか | User、ExpenseClaim、ExpensePayment、ExpenseItem（新）、ExpenseReport（新）、Notification（新） |
| E 給与 | 5 | **#232 J2** → **#231 J1** → **#237 J7** → **#235 J5** → #233 J3 → #234 J4 → #216 G3 → #236 J6 | `packages/payroll/**`、`packages/db/src/{payroll,payroll-yearend}.ts`、`apps/web/app/(app)/payroll/**`、`apps/web/app/me/{payslips,year-end,onboarding}/**`（新。組 D の殻の中） ほか | Employee、PayrollRun、PayrollBonusRun、Allowance（新）、EmployeeAllowance（新）、AttendanceSummary（新）、ResidentTaxYear（新）、YearEndDeclaration（新） |

## 共有のファイル

| ファイル | 持ち主 | ほかの組がしてよいこと |
| --- | --- | --- |
| `packages/db/prisma/schema.prisma` | モデルごとに各組（組と順番の表） | 逆の関連の 1 行だけ |
| `packages/db/src/calendar.ts` の `CALENDAR_RULES` | 組 E | 組 C（F3・G2）が自分の期限の規則を足す。自分の組の区画（`// 組 C` のコメントの下）にだけ足し、ほかの行は動かさない |
| `packages/db/src/action-center.ts` | 組 B | 組 C（F5・I4）・組 D（I3・H5）・組 E（J1・J5）が要対応の種類を足すときは、集める関数を自分の組のファイルに書き、`loadActionCenter` に 1 行で足す。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2） |
| `apps/web/components/app-shell/nav-items.ts` | 組 D | ナビ項目は増やさない（新しい作業は要対応に出す。#217 のレビュー）。入口がどうしても要るときは、組 D の Issue にコメントで頼む |
| `apps/web/app/me/**`（本人の画面） | 組 D（殻・nav・申請） | 本人の画面の入口は 申請・給与明細・年末調整・登録情報 の 4 つまで（#217 のレビュー）。組 E は `me/payslips`・`me/year-end`・`me/onboarding` の中だけを作り、入口を足さない。殻と nav は直さない |
| `packages/db/src/index.ts`・`packages/db/src/seed.ts` | 各組 | export と種のデータを、関連する行の隣（自分の組の区画）に足す。末尾には足さない |
| `docs/design/00`・`05`・`08`・`09` | 組 D（S0） | 08 は S0 のあと組 C（G1）が直す。09 の判断事項は、決定した Issue の組が自分の行を 1 行だけ足す・直す。ほかは直さない |
| `docs/design/22-payroll.md` | 組 E | S0（組 D）が冒頭の前提を先に直す。J2 はそのあとに着手する |
| `docs/design/23-users-and-expenses.md` | 組 D | E2（組 B）は I3 が main に入った後に役割の表だけを直す |

## Prisma の schema と migration

- `packages/db/prisma/schema.prisma` は 1 ファイルなので、モデルの持ち主を組で決める（組と順番の表の「Prisma のモデル」）。自分の組のモデルだけを直す。
- 新しいモデルは、自分の組の既存のモデルの直後に置く。ファイルの末尾には足さない（末尾は全員がぶつかる）。
- ほかの組のモデルに足してよいのは、Prisma が求める逆の関連の 1 行（そのモデルの関連の並びの最後）だけ。列は足さない。要るときは持ち主の組の Issue にコメントで頼む。
- migration は 1 PR に 1 つまで。名前は `<時刻>_<Issue番号>_<内容>`。ほかの PR の migration は直さない。
- merge の直前に main を取り込む。main に自分の migration より新しい時刻の migration が入っていたら、自分の migration を消して `prisma migrate dev` で作り直す。
- 列は足すだけにする。消す・名前を変えるときは、先に設計書と決定を直し、2 つの PR に分ける。
- migration を含む PR は、マージ担当が 1 本ずつ merge し、本番へ反映する（本番の migration は `scripts/deploy.sh` が `prisma migrate deploy` で流す）。

## merge と本番への反映（オーナーが決めること）

- 推奨: merge と反映は 1 か所（オーナーか、オーナーが決めた 1 つのセッション）に集め、main から `scripts/deploy.sh` で反映する。migration を含む PR は 1 本ずつ merge する。
- 1 日に 1〜2 回まとめて反映すると、5 つのセッションの PR が詰まらない。欠かせない Issue の PR を先に merge する。

## セッションごとの指示文

下の枠の中を、そのまま各セッションに貼ってください。

### セッション 1: 組 A（報告）

````text
あなたは niho-finance（niho-life/niho-finance）の実装を担当する Codex のセッション 1「組 A（報告）」です。

目標: 従業員 10 人までの会社が、このシステムだけで経理・経費精算・給与・決算を回せる水準にする（マルチテナントは作らない）。「欠かせない」Issue は 2027-01-15 前後に本番へ反映し終える。
全体の計画は #217。資料は `docs/research/freee-gap.md`（差分の一覧）、`docs/research/freee-gap-mock.html`（モック。Issue ごとの画面）、`docs/research/freee-gap-sessions.md`（この指示文）。

## 担当する Issue（この順に 1 件ずつ）

1. #194 A1 [報告] 貸借対照表と損益計算書を分け、前年同期・前期末との比較と構成比、取引先・タグの絞り込みを付ける
   - 欠かせない。待つ: #171
2. #195 A2 [報告] 月次推移に貸借対照表を加え、前年同月の差額と増減率を出す
   - 後回し可。待つ: #194（A1・組 A）
3. #196 A3 [帳簿] 口座ごとの出納帳と、取引先・タグ・セグメント別の補助元帳を出す
   - 後回し可。待つ: #120
4. #198 B1 [報告] 売掛金・買掛金を取引先ごとの残高と年齢表で見て、残高確認書を作る
   - 後回し可。待つ: #196（A3・組 A）
5. #199 B2 [資金繰り] 実績と予定を月ごとに並べる資金繰り表を出す
   - 後回し可。待つ: なし
6. #239 B4 [資金計画] 起点から 12 か月の資金計画を、自動の行と手で足す行で編集し、月末の現預金と 1 年後の残高を見る
   - 後回し可。待つ: #199（B2・組 A）
7. #200 B3 [予実] 会社全体とセグメント別の予算を科目と月で持ち、実績と比べる
   - 後回し可。待つ: #195（A2・組 A）、#239（B4・組 A）
8. #197 A4 [報告] セグメント損益で共通費を売上の比か決めた比率で配って見る（仕訳は作らない）
   - 後回し可。待つ: なし
9. #226 H2 [報告] 部門を作り仕訳の行に付けるかを決める（推奨: 作らず、セグメントで人と費用を見る）
   - 後回し可。待つ: #221（S0・組 D）

## 着手の前に読むもの（UI/UX のレビュー）

- 着手の前に、担当の Issue のコメントにある「UI/UX のレビュー」と、#217 の全体のレビュー（組をまたいでそろえること・用語・見た目）を読む。Issue の本文とほかのコメントも全部読む（コメントのほうが新しい）。
- モックや Issue の本文とレビューが食い違うときは、レビューを優先する（モックは作り直していない）。
- 判定が「オーナーの判断が要る」の Issue（#214・#222・#226・#239）は、判断が Issue のコメントに出るまで着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進める。
- そのあとで、モックの該当の画面（Issue の「モック」の節）と、Issue の「freee での流れと判断の材料」を見てから作る。
- この組に効くレビューの要点（#217 より）:
  - 報告は「決算書」「お金」「帳簿」の群を先に選び、その中の種類を選ぶ 2 段にする。チップを 1 列に並べない。
  - 資金繰り（#199）・資金計画（#239）・予実（#200）は別々の画面にせず、1 つの画面「資金繰り」（`/reports/cashflow`）の見方の切替（実績と予定／計画／予実）にまとめる。`reports/cash-plan/**` やナビの入口は作らない。資金計画は画面では見方の「計画」と呼ぶ。
  - 数字を枠で囲んだカードを並べない。余白と見出しの大きさで区切る（05 §3。モックの資金計画の見た目は使わない）。
  - 固定資産の正は 月次・決算 › 固定資産（`/closing/assets`、組 B）。帳簿 › 報告 には固定資産台帳へのリンクだけを置く（#194・#203 のコメント）。

## 待つ条件

- 「待つ」に書いた Issue が main に merge されるまで、その Issue には着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進めてよい。
- 組の中は順に進める。前の PR がレビュー待ちの間に次へ進むときは、触るファイルが重ならないことを確かめるか、前のブランチから切る。
- B4（#239、資金計画）は B2 の後、B3 の前。B4 と B3 は、B3（予算）とまとめるかのオーナーの判断が B4 のコメントに出るまで着手しない。業務委託の契約の行は F5（組 C）が main に入ってから足す。
- D1（組 B）が main に入ったら、報告の一覧に固定資産台帳へのリンクを 1 行足す（A1 か、その時点で開いている組 A の PR で）。
- H2 は決定の Issue で、オーナーの判断が出るまで着手しない。H2・B4 の判断を待つ間は A4 を先に進めてよい。作ると決まったら、仕訳の行と台帳（組 B）にかかるので、別の Issue に分けて組を決め直す。

## 触ってよい領域

- `packages/reports/src/{trial-balance,monthly,general-ledger,segments,cashflow-forecast,aging（新）,budget（新）}.ts`
- `packages/reports/src/exports/**`
- `apps/web/app/(app)/reports/**`
- `packages/db/src/{reports-query,recurring,aging-query（新）,budgets（新）}.ts`
- `docs/design/14-reports.md`
- `docs/design/21-cashflow.md`
- `apps/web/app/(app)/reports/cashflow/**`（資金繰りの画面。B2・B4・B3 は見方の切替で足し、別の画面は作らない）
- `packages/{reports,db}/src/cash-plan*.ts`（新。B4）
- Prisma のモデル（この組が持ち主）: Account（資金繰りの区分の列だけ）、Budget（新）、SegmentAllocation（新）、CashPlan（新。B4）、CashPlanLine（新。B4）

## 触らない領域（ほかの組の担当）

- 組 B（証憑・固定資産・取引の記録・点検）: `apps/web/app/(app)/documents/**`、`apps/web/app/(app)/entries/**`、`apps/web/app/(app)/closing/**`（固定資産・月次確認）、`apps/web/app/(app)/statements/**`（E3 だけ） ほか
- 組 C（取引先・支払・申告）: `apps/web/app/(app)/settings/partners/**`、`apps/web/app/(app)/settings/fiscal-years/**`、`apps/web/app/(app)/payables/**`、`packages/db/src/{payables,settings,transfer-batches（新）,payment-requests（新）}.ts` ほか
- 組 D（人・権限・申請）: `docs/design/00・01・05・06・08・09・23`（S0・H 系）、`apps/web/lib/{authz,actor}.ts`、`apps/web/proxy.ts`、`apps/web/components/app-shell/nav-items.ts` ほか
- 組 E（給与）: `packages/payroll/**`、`packages/db/src/{payroll,payroll-yearend}.ts`、`apps/web/app/(app)/payroll/**`、`apps/web/app/me/{payslips,year-end,onboarding}/**`（新。組 D の殻の中） ほか
- 要るときは自分で直さず、持ち主の組の Issue にコメントで頼む。

## Prisma の schema と migration

- `packages/db/prisma/schema.prisma` は 1 ファイルなので、モデルの持ち主を組で決める（組と順番の表の「Prisma のモデル」）。自分の組のモデルだけを直す。
- 新しいモデルは、自分の組の既存のモデルの直後に置く。ファイルの末尾には足さない（末尾は全員がぶつかる）。
- ほかの組のモデルに足してよいのは、Prisma が求める逆の関連の 1 行（そのモデルの関連の並びの最後）だけ。列は足さない。要るときは持ち主の組の Issue にコメントで頼む。
- migration は 1 PR に 1 つまで。名前は `<時刻>_<Issue番号>_<内容>`。ほかの PR の migration は直さない。
- merge の直前に main を取り込む。main に自分の migration より新しい時刻の migration が入っていたら、自分の migration を消して `prisma migrate dev` で作り直す。
- 列は足すだけにする。消す・名前を変えるときは、先に設計書と決定を直し、2 つの PR に分ける。
- migration を含む PR は、マージ担当が 1 本ずつ merge し、本番へ反映する（本番の migration は `scripts/deploy.sh` が `prisma migrate deploy` で流す）。

## 共有のファイル（決まった形でだけ足す）

- `packages/db/prisma/schema.prisma`: 持ち主はモデルごとに各組（組と順番の表）。逆の関連の 1 行だけ。
- `packages/db/src/calendar.ts` の `CALENDAR_RULES`: 持ち主は組 E。組 C（F3・G2）が自分の期限の規則を足す。自分の組の区画（`// 組 C` のコメントの下）にだけ足し、ほかの行は動かさない。
- `packages/db/src/action-center.ts`: 持ち主は組 B。組 C（F5・I4）・組 D（I3・H5）・組 E（J1・J5）が要対応の種類を足すときは、集める関数を自分の組のファイルに書き、`loadActionCenter` に 1 行で足す。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2）。
- `apps/web/components/app-shell/nav-items.ts`: 持ち主は組 D。ナビ項目は増やさない（新しい作業は要対応に出す。#217 のレビュー）。入口がどうしても要るときは、組 D の Issue にコメントで頼む。
- `apps/web/app/me/**`（本人の画面）: 持ち主は組 D（殻・nav・申請）。本人の画面の入口は 申請・給与明細・年末調整・登録情報 の 4 つまで（#217 のレビュー）。組 E は `me/payslips`・`me/year-end`・`me/onboarding` の中だけを作り、入口を足さない。殻と nav は直さない。
- `packages/db/src/index.ts`・`packages/db/src/seed.ts`: 持ち主は各組。export と種のデータを、関連する行の隣（自分の組の区画）に足す。末尾には足さない。
- `docs/design/00`・`05`・`08`・`09`: 持ち主は組 D（S0）。08 は S0 のあと組 C（G1）が直す。09 の判断事項は、決定した Issue の組が自分の行を 1 行だけ足す・直す。ほかは直さない。
- `docs/design/22-payroll.md`: 持ち主は組 E。S0（組 D）が冒頭の前提を先に直す。J2 はそのあとに着手する。
- `docs/design/23-users-and-expenses.md`: 持ち主は組 D。E2（組 B）は I3 が main に入った後に役割の表だけを直す。

## ブランチと PR

- 1 Issue = 1 ブランチ = 1 PR。ブランチは main から切り、名前は `codex/<Issue番号>-<短い英語>`。
- PR 本文に `Fixes #<Issue番号>`（Issue の一部だけなら `Refs #<Issue番号>`）。PR は Ready for review で出す（draft にしない）。PR・Issue のコメントは日本語。
- 仕様を変えるときは、設計書（`docs/design/`）を先に直し、決定を `docs/decisions/` に 1 件 1 ファイルで残す。
- 対象のテストを実行する。`packages/ledger` の不変条件テストと取込パーサのゴールデンテストを壊さない。テスト必須の変更で実行できなかったら、理由を PR に書く。CI を緑にする。
- merge と本番への反映は自分でしない。マージ担当が main から 1 本ずつ行う。

## 本番への反映後に確かめること

- merge と反映の後、Issue の「本番への反映後に確かめること」を確かめ、結果を Issue にコメントする。本番の画面に入れないときは、確かめる手順をコメントに書いてオーナーに頼む。
- テストのデータは架空の名前と額で作り、終わったら取り消す（反対仕訳・取消）。会社の実データを書き換えない。

- #194 A1: 本番で 帳簿 › 報告 の貸借対照表・損益計算書を開き、前年同期・前期末の比較、構成比、取引先・タグの絞り込みが出て、CSV と PDF に同じ列が出ること。資産合計と負債・純資産合計が一致すること。
- #195 A2: 本番で月次推移を貸借対照表に切り替え、各月末の残高がその日の試算表と一致すること。
- #196 A3: 本番で出納帳を口座ごとに開き、次月繰越が総勘定元帳の残高と一致すること。
- #198 B1: 本番で債権・債務の年齢表を開き、合計が基準日の売掛金・買掛金の残高と一致すること。
- #199 B2: 本番で資金繰りを月次の表に切り替え、実績の月の翌月繰越が月末の現預金の残高と一致すること。
- #239 B4: 本番で 帳簿 › 報告 › 資金計画 を開き、起点が今日の現預金と一致すること。手で足したテストの行（架空の採用 1 人）で月末の残高と会社負担の見込みが変わり、行を消すと元に戻ること。仕訳帳が変わらないこと。
- #200 B3: 本番で予実を開き、実績が月次推移と一致すること。
- #197 A4: 本番でセグメント損益の配り方を切り替え、配った後の合計が配る前と一致し、仕訳帳が変わらないこと。
- #226 H2: 決めた結果による（作らないなら確認はない）。

## 守ること

- このリポジトリは公開。会社の実データ・法人番号・口座番号・インボイス登録番号・Stripe のアカウント ID・内部 URL・秘密・個人情報を、コード・文書・Issue・PR・テストのフィクスチャに書かない。例は架空の値を使う。
- `AGENTS.md` の台帳の規則: 仕訳は貸借一致。登録後の仕訳は書き換えず、反対仕訳と新しい仕訳で訂正する。締めた期間には登録しない。削除は論理削除だけ。すべての変更を監査ログに残す。金額は JPY の整数（小数・浮動小数を使わない）。
- UI は `docs/design/05-ui-ux.md` に従う（骨格の語は漢語の名詞句、CTA は結果を表す動詞、内部の識別子を見せない）。
- 用語をそろえる（#217 のレビュー）: 申請する（提出するは使わない）／承認者（上長は設定でだけ使う）／立替精算（経費精算と言わない）／経費の種類（「経費科目」は使わない。申請者と承認者の画面に勘定科目と税区分を出さない）／申請の状態は 下書き・承認待ち・差戻し・支払待ち・支払済み・却下・取消済み／資金繰り（見方は 実績と予定・計画・予実）。
- 新しい作業は要対応に出し、ナビ項目も別の受信箱も増やさない。同じものの入口は 1 つにし、ほかはそこへのリンクにする。
- 見た目: 枠を重ねたカードや塗りの面を作らず、余白と見出しで区切る（05 §3）。モックの注記の青い囲み・枠・番号の色（`--note`）は 05 の token にないので使わない。注記は muted の文字と線、焦点は primary だけで表す。
- 囲み（callout）に左の縦罫線（`border-left`・`border-inline-start` などで片側だけに引く色の線）を使わない。囲まずに、小さなアイコンと太字の見出しの 1 行と本文を余白で区切る。警告の色はアイコンと見出しの文字だけに使う。どうしても囲むときは、4 辺とも同じ薄いグレーの 1px の線にする。
- GitHub の操作は `ghN`（gh-account niho3）で行う。素の `gh` は collaborator でないアカウントになり、ラベル付けや PR の作成が落ちる。
- 実装をほかの CLI に任せない。自分で編集し、自分で確かめる。
- 直すところに気づいた Issue（自分の組でなくても）には、コメントで残す。
````

### セッション 2: 組 B（証憑・固定資産・取引の記録・点検）

````text
あなたは niho-finance（niho-life/niho-finance）の実装を担当する Codex のセッション 2「組 B（証憑・固定資産・取引の記録・点検）」です。

目標: 従業員 10 人までの会社が、このシステムだけで経理・経費精算・給与・決算を回せる水準にする（マルチテナントは作らない）。「欠かせない」Issue は 2027-01-15 前後に本番へ反映し終える。
全体の計画は #217。資料は `docs/research/freee-gap.md`（差分の一覧）、`docs/research/freee-gap-mock.html`（モック。Issue ごとの画面）、`docs/research/freee-gap-sessions.md`（この指示文）。

## 担当する Issue（この順に 1 件ずつ）

1. #201 C1 [証憑] 証憑をサムネイルで一覧し、状態と種類で絞り、選んでダウンロードする。保存期限を出す
   - 欠かせない。待つ: #175、#181
2. #203 D1 [固定資産] 固定資産台帳を帳簿から開き、年度別の償却予定と台帳を書き出す
   - 欠かせない。待つ: なし
3. #204 D2 [経費・固定資産] 10 万円以上の備品を経費で記録するとき、固定資産にするかを聞く
   - 欠かせない。待つ: なし
4. #205 E1 [月次確認] 帳簿の点検: マイナスの現金・残った仮払金・税区分の取り違え・取引先のない売掛金・10 万円以上の消耗品を検知する
   - 欠かせない。待つ: #204（D2・組 B）
5. #208 E4 [監査ログ] 実行者・操作・キーワードで絞り、CSV で書き出す
   - 後回し可。待つ: なし
6. #202 C2 [証憑] 1 枚の写真に写った複数のレシートと、複数ページの PDF を分けて預ける
   - 後回し可。待つ: #201（C1・組 B）、#175
7. #209 E5 [取引] 取引をコピーして記録し、選んだ複数の取引をまとめて訂正する
   - 後回し可。待つ: なし
8. #207 E3 [明細] 同じ記録が続いたらルールを提案する
   - 後回し可。待つ: なし
9. #206 E2 [取引] 取引・証憑・決算の手順に税理士とのコメントを付け、未解決を要対応に出す
   - 後回し可。待つ: #224（H3・組 D）、#225（H5・組 D）、#229（I3・組 D）

## 着手の前に読むもの（UI/UX のレビュー）

- 着手の前に、担当の Issue のコメントにある「UI/UX のレビュー」と、#217 の全体のレビュー（組をまたいでそろえること・用語・見た目）を読む。Issue の本文とほかのコメントも全部読む（コメントのほうが新しい）。
- モックや Issue の本文とレビューが食い違うときは、レビューを優先する（モックは作り直していない）。
- 判定が「オーナーの判断が要る」の Issue（#214・#222・#226・#239）は、判断が Issue のコメントに出るまで着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進める。
- そのあとで、モックの該当の画面（Issue の「モック」の節）と、Issue の「freee での流れと判断の材料」を見てから作る。
- この組に効くレビューの要点（#217 より）:
  - `action-center.ts` の持ち主として、組をまたぐ新しい作業（承認待ち・差戻し・契約の更新・未解決のコメント・ルールの提案・写真の分割）を要対応に集める。ナビ項目も別の受信箱も増やさない。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2）。
  - 要対応の絞り込みのチップは 05 §2.2 の「すべて・記録・請求・入金・支払・期限・待機中」のまま（モックの `#rule-suggest` などは古い並び）。
  - 固定資産の正は 月次・決算 › 固定資産（`/closing/assets`）。帳簿 › 報告 の固定資産台帳はそこへのリンクにする（#203 のコメント）。
  - 受領した請求書の記録と、支払依頼（#230、組 C）の要対応での入口を 1 つにそろえる。書類の種類の語は既存の定数（「受領した請求書」など）に合わせる。

## 待つ条件

- 「待つ」に書いた Issue が main に merge されるまで、その Issue には着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進めてよい。
- 組の中は順に進める。前の PR がレビュー待ちの間に次へ進むときは、触るファイルが重ならないことを確かめるか、前のブランチから切る。
- F3（#212）の後半（取引の記録の画面での源泉の案内）をこの組が持つ。F3 の前半（組 C）と D2 が main に入ってから、E1 の後に 1 本の PR で足す。PR 本文は `Fixes #212`。
- E2（#206）は H3・H5・I3（組 D）が main に入ってから。23 の役割表を直すのは I3 の後。
- 組 B が遅れたら、C1・C2・E4（証憑と監査ログ）を 6 つめのセッションに分けられる（触るファイルが重ならない。E2 は C2 の後）。

## 触ってよい領域

- `apps/web/app/(app)/documents/**`
- `apps/web/app/(app)/entries/**`
- `apps/web/app/(app)/closing/**`（固定資産・月次確認）
- `apps/web/app/(app)/statements/**`（E3 だけ）
- `apps/web/app/(app)/settings/audit-log/**`
- `packages/db/src/{documents,fixed-assets,monthly-review,entries,audit-query,rules,comments（新）}.ts`
- `packages/ledger/src/{depreciation,reversal,suggest}.ts`
- `packages/reports/src/fixed-asset-register.ts`（新）
- `packages/reader/src/**`（C2 だけ）
- `docs/design/11・13・15・16`
- Prisma のモデル（この組が持ち主）: Document、FixedAsset、ReviewCheck（新）、RuleSuggestionDismissal（新）、Comment（新。E2）

## 触らない領域（ほかの組の担当）

- 組 A（報告）: `packages/reports/src/{trial-balance,monthly,general-ledger,segments,cashflow-forecast,aging（新）,budget（新）}.ts`、`packages/reports/src/exports/**`、`apps/web/app/(app)/reports/**`、`packages/db/src/{reports-query,recurring,aging-query（新）,budgets（新）}.ts` ほか
- 組 C（取引先・支払・申告）: `apps/web/app/(app)/settings/partners/**`、`apps/web/app/(app)/settings/fiscal-years/**`、`apps/web/app/(app)/payables/**`、`packages/db/src/{payables,settings,transfer-batches（新）,payment-requests（新）}.ts` ほか
- 組 D（人・権限・申請）: `docs/design/00・01・05・06・08・09・23`（S0・H 系）、`apps/web/lib/{authz,actor}.ts`、`apps/web/proxy.ts`、`apps/web/components/app-shell/nav-items.ts` ほか
- 組 E（給与）: `packages/payroll/**`、`packages/db/src/{payroll,payroll-yearend}.ts`、`apps/web/app/(app)/payroll/**`、`apps/web/app/me/{payslips,year-end,onboarding}/**`（新。組 D の殻の中） ほか
- 要るときは自分で直さず、持ち主の組の Issue にコメントで頼む。

## Prisma の schema と migration

- `packages/db/prisma/schema.prisma` は 1 ファイルなので、モデルの持ち主を組で決める（組と順番の表の「Prisma のモデル」）。自分の組のモデルだけを直す。
- 新しいモデルは、自分の組の既存のモデルの直後に置く。ファイルの末尾には足さない（末尾は全員がぶつかる）。
- ほかの組のモデルに足してよいのは、Prisma が求める逆の関連の 1 行（そのモデルの関連の並びの最後）だけ。列は足さない。要るときは持ち主の組の Issue にコメントで頼む。
- migration は 1 PR に 1 つまで。名前は `<時刻>_<Issue番号>_<内容>`。ほかの PR の migration は直さない。
- merge の直前に main を取り込む。main に自分の migration より新しい時刻の migration が入っていたら、自分の migration を消して `prisma migrate dev` で作り直す。
- 列は足すだけにする。消す・名前を変えるときは、先に設計書と決定を直し、2 つの PR に分ける。
- migration を含む PR は、マージ担当が 1 本ずつ merge し、本番へ反映する（本番の migration は `scripts/deploy.sh` が `prisma migrate deploy` で流す）。

## 共有のファイル（決まった形でだけ足す）

- `packages/db/prisma/schema.prisma`: 持ち主はモデルごとに各組（組と順番の表）。逆の関連の 1 行だけ。
- `packages/db/src/calendar.ts` の `CALENDAR_RULES`: 持ち主は組 E。組 C（F3・G2）が自分の期限の規則を足す。自分の組の区画（`// 組 C` のコメントの下）にだけ足し、ほかの行は動かさない。
- `packages/db/src/action-center.ts`: 持ち主は組 B。組 C（F5・I4）・組 D（I3・H5）・組 E（J1・J5）が要対応の種類を足すときは、集める関数を自分の組のファイルに書き、`loadActionCenter` に 1 行で足す。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2）。
- `apps/web/components/app-shell/nav-items.ts`: 持ち主は組 D。ナビ項目は増やさない（新しい作業は要対応に出す。#217 のレビュー）。入口がどうしても要るときは、組 D の Issue にコメントで頼む。
- `apps/web/app/me/**`（本人の画面）: 持ち主は組 D（殻・nav・申請）。本人の画面の入口は 申請・給与明細・年末調整・登録情報 の 4 つまで（#217 のレビュー）。組 E は `me/payslips`・`me/year-end`・`me/onboarding` の中だけを作り、入口を足さない。殻と nav は直さない。
- `packages/db/src/index.ts`・`packages/db/src/seed.ts`: 持ち主は各組。export と種のデータを、関連する行の隣（自分の組の区画）に足す。末尾には足さない。
- `docs/design/00`・`05`・`08`・`09`: 持ち主は組 D（S0）。08 は S0 のあと組 C（G1）が直す。09 の判断事項は、決定した Issue の組が自分の行を 1 行だけ足す・直す。ほかは直さない。
- `docs/design/22-payroll.md`: 持ち主は組 E。S0（組 D）が冒頭の前提を先に直す。J2 はそのあとに着手する。
- `docs/design/23-users-and-expenses.md`: 持ち主は組 D。E2（組 B）は I3 が main に入った後に役割の表だけを直す。

## ブランチと PR

- 1 Issue = 1 ブランチ = 1 PR。ブランチは main から切り、名前は `codex/<Issue番号>-<短い英語>`。
- PR 本文に `Fixes #<Issue番号>`（Issue の一部だけなら `Refs #<Issue番号>`）。PR は Ready for review で出す（draft にしない）。PR・Issue のコメントは日本語。
- 仕様を変えるときは、設計書（`docs/design/`）を先に直し、決定を `docs/decisions/` に 1 件 1 ファイルで残す。
- 対象のテストを実行する。`packages/ledger` の不変条件テストと取込パーサのゴールデンテストを壊さない。テスト必須の変更で実行できなかったら、理由を PR に書く。CI を緑にする。
- merge と本番への反映は自分でしない。マージ担当が main から 1 本ずつ行う。

## 本番への反映後に確かめること

- merge と反映の後、Issue の「本番への反映後に確かめること」を確かめ、結果を Issue にコメントする。本番の画面に入れないときは、確かめる手順をコメントに書いてオーナーに頼む。
- テストのデータは架空の名前と額で作り、終わったら取り消す（反対仕訳・取消）。会社の実データを書き換えない。

- #201 C1: 本番で 帳簿 › 証憑 をサムネイルに切り替え、状態と種類で絞り、選んだ証憑の zip が落とせて、監査ログに残ること。
- #203 D1: 本番で 月次・決算 › 固定資産 の台帳を開き、年度別の予定の合計が資産の詳細と一致し、CSV と PDF が落とせること。閲覧の役割でも開けること。
- #204 D2: 本番で 10 万円以上の備品を経費として記録しかけると案内が出て、固定資産を選ぶと仕訳と台帳が一緒に入ること（テスト用の取引は取消まで確かめる）。
- #205 E1: 本番で 月次・決算 › 月次確認 に帳簿の点検が出て、確認済みにした項目が次に出ないこと。
- #208 E4: 本番で 設定 › 監査ログ を実行者と操作で絞り、CSV を落とせること。
- #202 C2: 本番で 2 枚のレシートを写した画像を預け、2 件に分けられ、元のファイルが残ること。
- #209 E5: 本番でテスト用の取引 2 件を選んでセグメントを一括で訂正し、反対仕訳と新しい仕訳が件数分できること。
- #207 E3: 本番で同じ摘要の明細を 3 回同じ科目で記録したあと、ルールの提案が出ること。
- #206 E2: 本番で取引にコメントを付け、要対応に未解決として出て、閲覧の役割でもコメントだけできること。

## 守ること

- このリポジトリは公開。会社の実データ・法人番号・口座番号・インボイス登録番号・Stripe のアカウント ID・内部 URL・秘密・個人情報を、コード・文書・Issue・PR・テストのフィクスチャに書かない。例は架空の値を使う。
- `AGENTS.md` の台帳の規則: 仕訳は貸借一致。登録後の仕訳は書き換えず、反対仕訳と新しい仕訳で訂正する。締めた期間には登録しない。削除は論理削除だけ。すべての変更を監査ログに残す。金額は JPY の整数（小数・浮動小数を使わない）。
- UI は `docs/design/05-ui-ux.md` に従う（骨格の語は漢語の名詞句、CTA は結果を表す動詞、内部の識別子を見せない）。
- 用語をそろえる（#217 のレビュー）: 申請する（提出するは使わない）／承認者（上長は設定でだけ使う）／立替精算（経費精算と言わない）／経費の種類（「経費科目」は使わない。申請者と承認者の画面に勘定科目と税区分を出さない）／申請の状態は 下書き・承認待ち・差戻し・支払待ち・支払済み・却下・取消済み／資金繰り（見方は 実績と予定・計画・予実）。
- 新しい作業は要対応に出し、ナビ項目も別の受信箱も増やさない。同じものの入口は 1 つにし、ほかはそこへのリンクにする。
- 見た目: 枠を重ねたカードや塗りの面を作らず、余白と見出しで区切る（05 §3）。モックの注記の青い囲み・枠・番号の色（`--note`）は 05 の token にないので使わない。注記は muted の文字と線、焦点は primary だけで表す。
- 囲み（callout）に左の縦罫線（`border-left`・`border-inline-start` などで片側だけに引く色の線）を使わない。囲まずに、小さなアイコンと太字の見出しの 1 行と本文を余白で区切る。警告の色はアイコンと見出しの文字だけに使う。どうしても囲むときは、4 辺とも同じ薄いグレーの 1px の線にする。
- GitHub の操作は `ghN`（gh-account niho3）で行う。素の `gh` は collaborator でないアカウントになり、ラベル付けや PR の作成が落ちる。
- 実装をほかの CLI に任せない。自分で編集し、自分で確かめる。
- 直すところに気づいた Issue（自分の組でなくても）には、コメントで残す。
````

### セッション 3: 組 C（取引先・支払・申告）

````text
あなたは niho-finance（niho-life/niho-finance）の実装を担当する Codex のセッション 3「組 C（取引先・支払・申告）」です。

目標: 従業員 10 人までの会社が、このシステムだけで経理・経費精算・給与・決算を回せる水準にする（マルチテナントは作らない）。「欠かせない」Issue は 2027-01-15 前後に本番へ反映し終える。
全体の計画は #217。資料は `docs/research/freee-gap.md`（差分の一覧）、`docs/research/freee-gap-mock.html`（モック。Issue ごとの画面）、`docs/research/freee-gap-sessions.md`（この指示文）。

## 担当する Issue（この順に 1 件ずつ）

1. #214 G1 [申告] 申告に要る値をどこまで出すかを決め、03・08・17 の記述をそろえる
   - 欠かせない。待つ: #221（S0・組 D）
2. #210 F1 [取引先] 住所・メール・担当者・敬称・振込先・源泉徴収の既定を台帳で持ち、CSV の取込・書き出しと統合を行う
   - 欠かせない。待つ: #222（H4・組 D）
3. #212 F3 [支払] 個人への報酬を記録するとき源泉所得税を計算し、預り金と納付の期限を作る
   - 欠かせない。待つ: #210（F1・組 C）
4. #238 F5 [支払] 業務委託の契約を台帳に持ち、期間中の支払予定を立て、取引条件の明示・60 日以内の支払期日・30 日前の予告を守る
   - 欠かせない。待つ: #210（F1・組 C）、#212（F3・組 C）
5. #230 I4 [支払依頼] 受け取った請求書の支払を申請し、承認されたら支払予定にする
   - 後回し可。待つ: #229（I3・組 D）、#210（F1・組 C）、#212（F3・組 C）
6. #211 F2 [支払] 支払予定・立替・給与から総合振込のファイル（全銀協形式）を作る
   - 後回し可。待つ: #210（F1・組 C）、#222（H4・組 D）、#229（I3・組 D）、#232（J2・組 E）
7. #215 G2 [消費税] 期ごとに課税事業者かを判定し、届出の期限を期限の一覧に足す
   - 後回し可。待つ: #214（G1・組 C）

## 着手の前に読むもの（UI/UX のレビュー）

- 着手の前に、担当の Issue のコメントにある「UI/UX のレビュー」と、#217 の全体のレビュー（組をまたいでそろえること・用語・見た目）を読む。Issue の本文とほかのコメントも全部読む（コメントのほうが新しい）。
- モックや Issue の本文とレビューが食い違うときは、レビューを優先する（モックは作り直していない）。
- 判定が「オーナーの判断が要る」の Issue（#214・#222・#226・#239）は、判断が Issue のコメントに出るまで着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進める。
- そのあとで、モックの該当の画面（Issue の「モック」の節）と、Issue の「freee での流れと判断の材料」を見てから作る。
- この組に効くレビューの要点（#217 より）:
  - 契約の更新・支払依頼の承認待ちは要対応の「支払」の分類に出し、ナビ項目を足さない。支払依頼（#230）と受領した請求書の記録（組 B）の入口を 1 つにそろえる。
  - 申請の状態は 下書き・承認待ち・差戻し・支払待ち・支払済み・却下・取消済み（立替精算と同じ）。設定の索引では、取引先は「取引先と支払」の群に入る（索引の持ち主は組 D）。

## 待つ条件

- 「待つ」に書いた Issue が main に merge されるまで、その Issue には着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進めてよい。
- 組の中は順に進める。前の PR がレビュー待ちの間に次へ進むときは、触るファイルが重ならないことを確かめるか、前のブランチから切る。
- G1（#214）はオーナーの判断が出るまで着手しない。判断が出ても、S0（#221）が main に入ってから（08 を同時に直さない）。待つ間は F1 から進めてよい。F1 は H4（#222）の暗号化の部品が main に入ってから、振込先の口座をその部品で持つ。
- F3 はこの組で前半（計算の部品 `packages/ledger/src/withholding.ts` と支払予定）を作る。PR 本文は `Refs #212`（Issue は閉じない）。後半は組 B が作って閉じる。
- I4・F2 は組 D の I3（承認）と組 E の J2（給与の確定）が main に入ってから。
- F5（#238、業務委託の契約）は F1・F3 の後。フリーランス法・所得税法の条文は Issue の「出典」の e-Gov の条文で確かめ、設計書にも出典を書く。

## 触ってよい領域

- `apps/web/app/(app)/settings/partners/**`
- `apps/web/app/(app)/settings/fiscal-years/**`
- `apps/web/app/(app)/payables/**`
- `packages/db/src/{payables,settings,transfer-batches（新）,payment-requests（新）}.ts`
- `packages/ledger/src/{payables,fiscal-year,withholding（新）}.ts`
- `packages/importers/src/zengin/**`（新）
- `docs/design/03・10・17・25`
- `apps/web/app/(app)/payables/contracts/**`（新。F5）
- `packages/{ledger,db}/src/service-contract*.ts`（新。F5）
- Prisma のモデル（この組が持ち主）: Partner、Payable、PaymentRequest（新）、TransferBatch（新）、FiscalYear（G2 の判定の列だけ）、ServiceContract（新。F5）

## 触らない領域（ほかの組の担当）

- 組 A（報告）: `packages/reports/src/{trial-balance,monthly,general-ledger,segments,cashflow-forecast,aging（新）,budget（新）}.ts`、`packages/reports/src/exports/**`、`apps/web/app/(app)/reports/**`、`packages/db/src/{reports-query,recurring,aging-query（新）,budgets（新）}.ts` ほか
- 組 B（証憑・固定資産・取引の記録・点検）: `apps/web/app/(app)/documents/**`、`apps/web/app/(app)/entries/**`、`apps/web/app/(app)/closing/**`（固定資産・月次確認）、`apps/web/app/(app)/statements/**`（E3 だけ） ほか
- 組 D（人・権限・申請）: `docs/design/00・01・05・06・08・09・23`（S0・H 系）、`apps/web/lib/{authz,actor}.ts`、`apps/web/proxy.ts`、`apps/web/components/app-shell/nav-items.ts` ほか
- 組 E（給与）: `packages/payroll/**`、`packages/db/src/{payroll,payroll-yearend}.ts`、`apps/web/app/(app)/payroll/**`、`apps/web/app/me/{payslips,year-end,onboarding}/**`（新。組 D の殻の中） ほか
- 要るときは自分で直さず、持ち主の組の Issue にコメントで頼む。

## Prisma の schema と migration

- `packages/db/prisma/schema.prisma` は 1 ファイルなので、モデルの持ち主を組で決める（組と順番の表の「Prisma のモデル」）。自分の組のモデルだけを直す。
- 新しいモデルは、自分の組の既存のモデルの直後に置く。ファイルの末尾には足さない（末尾は全員がぶつかる）。
- ほかの組のモデルに足してよいのは、Prisma が求める逆の関連の 1 行（そのモデルの関連の並びの最後）だけ。列は足さない。要るときは持ち主の組の Issue にコメントで頼む。
- migration は 1 PR に 1 つまで。名前は `<時刻>_<Issue番号>_<内容>`。ほかの PR の migration は直さない。
- merge の直前に main を取り込む。main に自分の migration より新しい時刻の migration が入っていたら、自分の migration を消して `prisma migrate dev` で作り直す。
- 列は足すだけにする。消す・名前を変えるときは、先に設計書と決定を直し、2 つの PR に分ける。
- migration を含む PR は、マージ担当が 1 本ずつ merge し、本番へ反映する（本番の migration は `scripts/deploy.sh` が `prisma migrate deploy` で流す）。

## 共有のファイル（決まった形でだけ足す）

- `packages/db/prisma/schema.prisma`: 持ち主はモデルごとに各組（組と順番の表）。逆の関連の 1 行だけ。
- `packages/db/src/calendar.ts` の `CALENDAR_RULES`: 持ち主は組 E。組 C（F3・G2）が自分の期限の規則を足す。自分の組の区画（`// 組 C` のコメントの下）にだけ足し、ほかの行は動かさない。
- `packages/db/src/action-center.ts`: 持ち主は組 B。組 C（F5・I4）・組 D（I3・H5）・組 E（J1・J5）が要対応の種類を足すときは、集める関数を自分の組のファイルに書き、`loadActionCenter` に 1 行で足す。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2）。
- `apps/web/components/app-shell/nav-items.ts`: 持ち主は組 D。ナビ項目は増やさない（新しい作業は要対応に出す。#217 のレビュー）。入口がどうしても要るときは、組 D の Issue にコメントで頼む。
- `apps/web/app/me/**`（本人の画面）: 持ち主は組 D（殻・nav・申請）。本人の画面の入口は 申請・給与明細・年末調整・登録情報 の 4 つまで（#217 のレビュー）。組 E は `me/payslips`・`me/year-end`・`me/onboarding` の中だけを作り、入口を足さない。殻と nav は直さない。
- `packages/db/src/index.ts`・`packages/db/src/seed.ts`: 持ち主は各組。export と種のデータを、関連する行の隣（自分の組の区画）に足す。末尾には足さない。
- `docs/design/00`・`05`・`08`・`09`: 持ち主は組 D（S0）。08 は S0 のあと組 C（G1）が直す。09 の判断事項は、決定した Issue の組が自分の行を 1 行だけ足す・直す。ほかは直さない。
- `docs/design/22-payroll.md`: 持ち主は組 E。S0（組 D）が冒頭の前提を先に直す。J2 はそのあとに着手する。
- `docs/design/23-users-and-expenses.md`: 持ち主は組 D。E2（組 B）は I3 が main に入った後に役割の表だけを直す。

## ブランチと PR

- 1 Issue = 1 ブランチ = 1 PR。ブランチは main から切り、名前は `codex/<Issue番号>-<短い英語>`。
- PR 本文に `Fixes #<Issue番号>`（Issue の一部だけなら `Refs #<Issue番号>`）。PR は Ready for review で出す（draft にしない）。PR・Issue のコメントは日本語。
- 仕様を変えるときは、設計書（`docs/design/`）を先に直し、決定を `docs/decisions/` に 1 件 1 ファイルで残す。
- 対象のテストを実行する。`packages/ledger` の不変条件テストと取込パーサのゴールデンテストを壊さない。テスト必須の変更で実行できなかったら、理由を PR に書く。CI を緑にする。
- merge と本番への反映は自分でしない。マージ担当が main から 1 本ずつ行う。

## 本番への反映後に確かめること

- merge と反映の後、Issue の「本番への反映後に確かめること」を確かめ、結果を Issue にコメントする。本番の画面に入れないときは、確かめる手順をコメントに書いてオーナーに頼む。
- テストのデータは架空の名前と額で作り、終わったら取り消す（反対仕訳・取消）。会社の実データを書き換えない。

- #214 G1: 決定と設計書の変更だけ。本番の確認はない。
- #210 F1: 本番で 設定 › 取引先 で住所・メール・振込先・源泉徴収の既定を編集でき、CSV の書き出しの件数が一覧と一致すること。
- #212 F3: 本番で個人の取引先（テスト用の架空の取引先）への報酬を支払予定に登録し、源泉所得税の行と納付の期限ができること（登録したテストの支払予定は取り消す）。
- #238 F5: 本番でテスト用の架空の個人の取引先と 6 か月の月額の契約を登録し、6 本の支払予定（計上日は各月末）ができ、期限の一覧に「更新するかを決める」と「予告の期限」が出ること。明示の記録がない間は要対応に出ること（テストの契約と支払予定は取り消す）。
- #230 I4: 本番で支払依頼を 1 件出し、承認すると 支払 › 支払予定 に出ること。
- #211 F2: 本番で振込のファイルを作り、銀行の総合振込の取込の画面で読み込めること（送信はしない）。ファイルを作った記録が監査ログにあること。
- #215 G2: 本番で 設定 › 会計期間 に各期の課税の判定と届出の期限が出ること。

## 守ること

- このリポジトリは公開。会社の実データ・法人番号・口座番号・インボイス登録番号・Stripe のアカウント ID・内部 URL・秘密・個人情報を、コード・文書・Issue・PR・テストのフィクスチャに書かない。例は架空の値を使う。
- `AGENTS.md` の台帳の規則: 仕訳は貸借一致。登録後の仕訳は書き換えず、反対仕訳と新しい仕訳で訂正する。締めた期間には登録しない。削除は論理削除だけ。すべての変更を監査ログに残す。金額は JPY の整数（小数・浮動小数を使わない）。
- UI は `docs/design/05-ui-ux.md` に従う（骨格の語は漢語の名詞句、CTA は結果を表す動詞、内部の識別子を見せない）。
- 用語をそろえる（#217 のレビュー）: 申請する（提出するは使わない）／承認者（上長は設定でだけ使う）／立替精算（経費精算と言わない）／経費の種類（「経費科目」は使わない。申請者と承認者の画面に勘定科目と税区分を出さない）／申請の状態は 下書き・承認待ち・差戻し・支払待ち・支払済み・却下・取消済み／資金繰り（見方は 実績と予定・計画・予実）。
- 新しい作業は要対応に出し、ナビ項目も別の受信箱も増やさない。同じものの入口は 1 つにし、ほかはそこへのリンクにする。
- 見た目: 枠を重ねたカードや塗りの面を作らず、余白と見出しで区切る（05 §3）。モックの注記の青い囲み・枠・番号の色（`--note`）は 05 の token にないので使わない。注記は muted の文字と線、焦点は primary だけで表す。
- 囲み（callout）に左の縦罫線（`border-left`・`border-inline-start` などで片側だけに引く色の線）を使わない。囲まずに、小さなアイコンと太字の見出しの 1 行と本文を余白で区切る。警告の色はアイコンと見出しの文字だけに使う。どうしても囲むときは、4 辺とも同じ薄いグレーの 1px の線にする。
- GitHub の操作は `ghN`（gh-account niho3）で行う。素の `gh` は collaborator でないアカウントになり、ラベル付けや PR の作成が落ちる。
- 実装をほかの CLI に任せない。自分で編集し、自分で確かめる。
- 直すところに気づいた Issue（自分の組でなくても）には、コメントで残す。
````

### セッション 4: 組 D（人・権限・申請）

````text
あなたは niho-finance（niho-life/niho-finance）の実装を担当する Codex のセッション 4「組 D（人・権限・申請）」です。

目標: 従業員 10 人までの会社が、このシステムだけで経理・経費精算・給与・決算を回せる水準にする（マルチテナントは作らない）。「欠かせない」Issue は 2027-01-15 前後に本番へ反映し終える。
全体の計画は #217。資料は `docs/research/freee-gap.md`（差分の一覧）、`docs/research/freee-gap-mock.html`（モック。Issue ごとの画面）、`docs/research/freee-gap-sessions.md`（この指示文）。

## 担当する Issue（この順に 1 件ずつ）

1. #221 S0 [設計] 規模の前提を「1 社・JPY・従業員 10 人まで、マルチテナントなし」に改め、範囲と時期をそろえる
   - 欠かせない。待つ: なし
2. #222 H4 [個人情報] 従業員の住所・口座・マイナンバーの持ち方を決め、暗号化と閲覧の記録を入れる
   - 欠かせない。待つ: #221（S0・組 D）
3. #223 H1 [組織] 利用者と従業員を結び、既定のセグメントと承認者（上長）を付ける（部門は作らない）
   - 欠かせない。待つ: #221（S0・組 D）
4. #224 H3 [権限] 従業員の役割を足し、本人の申請・給与明細・年末調整だけを見られるようにする
   - 欠かせない。待つ: #221（S0・組 D）、#222（H4・組 D）
5. #225 H5 [通知] 利用者ごとにメールで知らせる（承認待ち・差戻し・承認・支払・給与明細の公開）
   - 欠かせない。待つ: #224（H3・組 D）
6. #227 I1 [経費精算] 経費科目（従業員が選ぶ名前と、科目・税区分の組）を設定する
   - 欠かせない。待つ: #221（S0・組 D）
7. #228 I2 [承認] 承認を 1 段にし、承認者を「申請者の上長、いなければ既定の承認者」で決める
   - 欠かせない。待つ: #223（H1・組 D）、#224（H3・組 D）
8. #229 I3 [立替精算] 従業員が申請し、承認を経て支払う（下書き・差戻し・却下・複数の明細）
   - 欠かせない。待つ: #227（I1・組 D）、#228（I2・組 D）、#225（H5・組 D）
9. #213 F4 [立替精算] 交通費を区間で入力し、精算書の PDF を出す
   - 後回し可。待つ: #229（I3・組 D）

## 着手の前に読むもの（UI/UX のレビュー）

- 着手の前に、担当の Issue のコメントにある「UI/UX のレビュー」と、#217 の全体のレビュー（組をまたいでそろえること・用語・見た目）を読む。Issue の本文とほかのコメントも全部読む（コメントのほうが新しい）。
- モックや Issue の本文とレビューが食い違うときは、レビューを優先する（モックは作り直していない）。
- 判定が「オーナーの判断が要る」の Issue（#214・#222・#226・#239）は、判断が Issue のコメントに出るまで着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進める。
- そのあとで、モックの該当の画面（Issue の「モック」の節）と、Issue の「freee での流れと判断の材料」を見てから作る。
- この組に効くレビューの要点（#217 より）:
  - 承認の画面は 1 つ。申請の中身（日付・内容・金額・証憑）と、承認する・差し戻す・却下する の 3 つの操作だけを出す。承認する人に仕訳・勘定科目・税区分を見せない（仕訳は経理の詳細に畳む）。
  - 承認経路の画面（#228）と、通知の受け取りの設定（#225）は作らない。承認者は 設定 › 利用者 の中の 1 行（既定の承認者）にする。
  - 設定の索引を「会社と会計／取引先と支払／人と権限／記録と連携」の 4 群に分け、1 列に並べない（`nav-items.ts` と設定の索引の持ち主として）。
  - 本人の画面（`/me`）は 申請・給与明細・年末調整・登録情報 の 4 つまで。スマホを優先し、経理の画面やナビは見せない。承認者には「申請」の上に「承認待ち n 件」の節を出す（0 件なら出さない。ナビ項目にしない）。入社の入力はナビに足さない。
  - 用語を #221 で 05 §4 の文言の表に足し、00・08 に残る「経費精算」を「立替精算」に直す。

## 待つ条件

- 「待つ」に書いた Issue が main に merge されるまで、その Issue には着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進めてよい。
- 組の中は順に進める。前の PR がレビュー待ちの間に次へ進むときは、触るファイルが重ならないことを確かめるか、前のブランチから切る。
- この組の S0（#221）と H4（#222）が、全体で最初に終える Issue。S0 は設計書だけなので半日で PR にし、すぐ merge してもらう。H4 はオーナーの判断（案 A・B・C）が Issue のコメントに出るまで着手しない。判断を待つ間に H1 を先に進めてよい（H1 は H4 を待たない）。
- H3 で本人の画面の殻（`apps/web/app/me/**`）を作り、申請・給与明細・年末調整・登録情報 の 4 つの入口を置く（給与明細・年末調整は「準備中」で先に置き、中身は組 E が作る）。入社の入力と承認はナビに足さない。
- nav-items.ts と 00・05・08・09・23 の持ち主。ほかの組から頼まれたら、その組の Issue にコメントで返す。

## 触ってよい領域

- `docs/design/00・01・05・06・08・09・23`（S0・H 系）
- `apps/web/lib/{authz,actor}.ts`
- `apps/web/proxy.ts`
- `apps/web/components/app-shell/nav-items.ts`
- `apps/web/app/me/**`（新。本人の画面の殻。中の給与明細・年末調整・入社の入力は組 E）
- `apps/web/app/(app)/settings/users/**`
- `apps/web/app/(app)/settings/expense-items/**`（新）
- `apps/web/app/(app)/expenses/**`
- `packages/db/src/{users,expenses,expense-items（新）,notifications（新）,crypto（新）}.ts`
- `apps/web/lib/jobs/notify.ts`（新）
- `apps/web/lib/pdf/expense-claim*`（新）
- Prisma のモデル（この組が持ち主）: User、ExpenseClaim、ExpensePayment、ExpenseItem（新）、ExpenseReport（新）、Notification（新）

## 触らない領域（ほかの組の担当）

- 組 A（報告）: `packages/reports/src/{trial-balance,monthly,general-ledger,segments,cashflow-forecast,aging（新）,budget（新）}.ts`、`packages/reports/src/exports/**`、`apps/web/app/(app)/reports/**`、`packages/db/src/{reports-query,recurring,aging-query（新）,budgets（新）}.ts` ほか
- 組 B（証憑・固定資産・取引の記録・点検）: `apps/web/app/(app)/documents/**`、`apps/web/app/(app)/entries/**`、`apps/web/app/(app)/closing/**`（固定資産・月次確認）、`apps/web/app/(app)/statements/**`（E3 だけ） ほか
- 組 C（取引先・支払・申告）: `apps/web/app/(app)/settings/partners/**`、`apps/web/app/(app)/settings/fiscal-years/**`、`apps/web/app/(app)/payables/**`、`packages/db/src/{payables,settings,transfer-batches（新）,payment-requests（新）}.ts` ほか
- 組 E（給与）: `packages/payroll/**`、`packages/db/src/{payroll,payroll-yearend}.ts`、`apps/web/app/(app)/payroll/**`、`apps/web/app/me/{payslips,year-end,onboarding}/**`（新。組 D の殻の中） ほか
- 要るときは自分で直さず、持ち主の組の Issue にコメントで頼む。

## Prisma の schema と migration

- `packages/db/prisma/schema.prisma` は 1 ファイルなので、モデルの持ち主を組で決める（組と順番の表の「Prisma のモデル」）。自分の組のモデルだけを直す。
- 新しいモデルは、自分の組の既存のモデルの直後に置く。ファイルの末尾には足さない（末尾は全員がぶつかる）。
- ほかの組のモデルに足してよいのは、Prisma が求める逆の関連の 1 行（そのモデルの関連の並びの最後）だけ。列は足さない。要るときは持ち主の組の Issue にコメントで頼む。
- migration は 1 PR に 1 つまで。名前は `<時刻>_<Issue番号>_<内容>`。ほかの PR の migration は直さない。
- merge の直前に main を取り込む。main に自分の migration より新しい時刻の migration が入っていたら、自分の migration を消して `prisma migrate dev` で作り直す。
- 列は足すだけにする。消す・名前を変えるときは、先に設計書と決定を直し、2 つの PR に分ける。
- migration を含む PR は、マージ担当が 1 本ずつ merge し、本番へ反映する（本番の migration は `scripts/deploy.sh` が `prisma migrate deploy` で流す）。

## 共有のファイル（決まった形でだけ足す）

- `packages/db/prisma/schema.prisma`: 持ち主はモデルごとに各組（組と順番の表）。逆の関連の 1 行だけ。
- `packages/db/src/calendar.ts` の `CALENDAR_RULES`: 持ち主は組 E。組 C（F3・G2）が自分の期限の規則を足す。自分の組の区画（`// 組 C` のコメントの下）にだけ足し、ほかの行は動かさない。
- `packages/db/src/action-center.ts`: 持ち主は組 B。組 C（F5・I4）・組 D（I3・H5）・組 E（J1・J5）が要対応の種類を足すときは、集める関数を自分の組のファイルに書き、`loadActionCenter` に 1 行で足す。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2）。
- `apps/web/components/app-shell/nav-items.ts`: 持ち主は組 D。ナビ項目は増やさない（新しい作業は要対応に出す。#217 のレビュー）。入口がどうしても要るときは、組 D の Issue にコメントで頼む。
- `apps/web/app/me/**`（本人の画面）: 持ち主は組 D（殻・nav・申請）。本人の画面の入口は 申請・給与明細・年末調整・登録情報 の 4 つまで（#217 のレビュー）。組 E は `me/payslips`・`me/year-end`・`me/onboarding` の中だけを作り、入口を足さない。殻と nav は直さない。
- `packages/db/src/index.ts`・`packages/db/src/seed.ts`: 持ち主は各組。export と種のデータを、関連する行の隣（自分の組の区画）に足す。末尾には足さない。
- `docs/design/00`・`05`・`08`・`09`: 持ち主は組 D（S0）。08 は S0 のあと組 C（G1）が直す。09 の判断事項は、決定した Issue の組が自分の行を 1 行だけ足す・直す。ほかは直さない。
- `docs/design/22-payroll.md`: 持ち主は組 E。S0（組 D）が冒頭の前提を先に直す。J2 はそのあとに着手する。
- `docs/design/23-users-and-expenses.md`: 持ち主は組 D。E2（組 B）は I3 が main に入った後に役割の表だけを直す。

## ブランチと PR

- 1 Issue = 1 ブランチ = 1 PR。ブランチは main から切り、名前は `codex/<Issue番号>-<短い英語>`。
- PR 本文に `Fixes #<Issue番号>`（Issue の一部だけなら `Refs #<Issue番号>`）。PR は Ready for review で出す（draft にしない）。PR・Issue のコメントは日本語。
- 仕様を変えるときは、設計書（`docs/design/`）を先に直し、決定を `docs/decisions/` に 1 件 1 ファイルで残す。
- 対象のテストを実行する。`packages/ledger` の不変条件テストと取込パーサのゴールデンテストを壊さない。テスト必須の変更で実行できなかったら、理由を PR に書く。CI を緑にする。
- merge と本番への反映は自分でしない。マージ担当が main から 1 本ずつ行う。

## 本番への反映後に確かめること

- merge と反映の後、Issue の「本番への反映後に確かめること」を確かめ、結果を Issue にコメントする。本番の画面に入れないときは、確かめる手順をコメントに書いてオーナーに頼む。
- テストのデータは架空の名前と額で作り、終わったら取り消す（反対仕訳・取消）。会社の実データを書き換えない。

- #221 S0: 設計書の変更だけで本番の確認はない。main の 00・05・08・22・23 に「従業員 10 人まで、マルチテナントなし」と期限が載っていることを確かめる。
- #222 H4: 本番の起動で暗号の鍵を読めること（Cloud Run のログで確かめる。鍵の値は書かない）。F1・J1 の反映後に、住所・口座が伏せ字で出て、全体を見る操作が 設定 › 監査ログ に残ること。
- #223 H1: 本番で 設定 › 利用者 に 既定のセグメント と 承認者（上長）の列が出て、変えると監査ログに残ること。
- #224 H3: 本番で従業員の役割のテスト用の利用者（架空の名前）で入り、本人の画面（/me）だけが開き、帳簿・他人の申請・他人の給与明細の URL が権限の画面になること。
- #225 H5: 本番で申請を 1 件出し、承認者にメールが 1 通だけ届き、本文に金額が入っていないこと。
- #227 I1: 本番で 設定 › 経費科目 に既定の経費科目が並び、申請の画面では科目ではなく経費科目の名前を選べること。
- #228 I2: 本番で 設定 › 利用者 の承認者を変え、次の申請からその人に届くこと（申請中のものは変わらない）。
- #229 I3: 本番でテスト用の申請（少額）を 申請 → 承認 → 支払 まで通し、計上と支払の 2 本の仕訳ができ、未払金〔立替精算〕が 0 に戻ること。差戻しと取消も 1 件ずつ確かめ、取消の反対仕訳があること。
- #213 F4: 本番で交通費の明細を 1 件足した申請を出し、精算書の PDF に区間と運賃が載ること。

## 守ること

- このリポジトリは公開。会社の実データ・法人番号・口座番号・インボイス登録番号・Stripe のアカウント ID・内部 URL・秘密・個人情報を、コード・文書・Issue・PR・テストのフィクスチャに書かない。例は架空の値を使う。
- `AGENTS.md` の台帳の規則: 仕訳は貸借一致。登録後の仕訳は書き換えず、反対仕訳と新しい仕訳で訂正する。締めた期間には登録しない。削除は論理削除だけ。すべての変更を監査ログに残す。金額は JPY の整数（小数・浮動小数を使わない）。
- UI は `docs/design/05-ui-ux.md` に従う（骨格の語は漢語の名詞句、CTA は結果を表す動詞、内部の識別子を見せない）。
- 用語をそろえる（#217 のレビュー）: 申請する（提出するは使わない）／承認者（上長は設定でだけ使う）／立替精算（経費精算と言わない）／経費の種類（「経費科目」は使わない。申請者と承認者の画面に勘定科目と税区分を出さない）／申請の状態は 下書き・承認待ち・差戻し・支払待ち・支払済み・却下・取消済み／資金繰り（見方は 実績と予定・計画・予実）。
- 新しい作業は要対応に出し、ナビ項目も別の受信箱も増やさない。同じものの入口は 1 つにし、ほかはそこへのリンクにする。
- 見た目: 枠を重ねたカードや塗りの面を作らず、余白と見出しで区切る（05 §3）。モックの注記の青い囲み・枠・番号の色（`--note`）は 05 の token にないので使わない。注記は muted の文字と線、焦点は primary だけで表す。
- 囲み（callout）に左の縦罫線（`border-left`・`border-inline-start` などで片側だけに引く色の線）を使わない。囲まずに、小さなアイコンと太字の見出しの 1 行と本文を余白で区切る。警告の色はアイコンと見出しの文字だけに使う。どうしても囲むときは、4 辺とも同じ薄いグレーの 1px の線にする。
- GitHub の操作は `ghN`（gh-account niho3）で行う。素の `gh` は collaborator でないアカウントになり、ラベル付けや PR の作成が落ちる。
- 実装をほかの CLI に任せない。自分で編集し、自分で確かめる。
- 直すところに気づいた Issue（自分の組でなくても）には、コメントで残す。
````

### セッション 5: 組 E（給与）

````text
あなたは niho-finance（niho-life/niho-finance）の実装を担当する Codex のセッション 5「組 E（給与）」です。

目標: 従業員 10 人までの会社が、このシステムだけで経理・経費精算・給与・決算を回せる水準にする（マルチテナントは作らない）。「欠かせない」Issue は 2027-01-15 前後に本番へ反映し終える。
全体の計画は #217。資料は `docs/research/freee-gap.md`（差分の一覧）、`docs/research/freee-gap-mock.html`（モック。Issue ごとの画面）、`docs/research/freee-gap-sessions.md`（この指示文）。

## 担当する Issue（この順に 1 件ずつ）

1. #232 J2 [給与] 手当・控除のマスタを持ち、10 人分をまとめて計算し、前月との差を確かめて確定する
   - 欠かせない。待つ: #221（S0・組 D）
2. #231 J1 [給与] 従業員台帳を広げ、入社の情報を本人に入れてもらい、入社・退社の手続きの元データを出す
   - 欠かせない。待つ: #221（S0・組 D）、#222（H4・組 D）、#224（H3・組 D）、#232（J2・組 E）
3. #237 J7 [給与] 期の途中の役員の就任・退任と役員報酬の改定を記録し、定期同額・事前確定届出・社会保険・登記の期限を出す
   - 欠かせない。待つ: #232（J2・組 E）、#231（J1・組 E）
4. #235 J5 [給与] 給与明細・賞与明細・源泉徴収票を本人の画面に公開し、メールで知らせる
   - 欠かせない。待つ: #224（H3・組 D）、#225（H5・組 D）、#232（J2・組 E）
5. #233 J3 [給与] 勤怠の月の集計を取り込み、時間外・休日・深夜の割増と欠勤の控除を計算する
   - 後回し可。待つ: #232（J2・組 E）
6. #234 J4 [給与] 住民税の特別徴収を市区町村ごとに持ち、6 月の切替と納付の内訳を作る
   - 後回し可。待つ: #231（J1・組 E）
7. #216 G3 [給与] 算定基礎・月額変更・労働保険の年度更新の元データを出す
   - 後回し可。待つ: #232（J2・組 E）
8. #236 J6 [年末調整] 従業員が扶養控除等の申告と保険料控除を自分で入力し、経理が確かめて計算する
   - 後回し可。待つ: #224（H3・組 D）、#225（H5・組 D）、#231（J1・組 E）

## 着手の前に読むもの（UI/UX のレビュー）

- 着手の前に、担当の Issue のコメントにある「UI/UX のレビュー」と、#217 の全体のレビュー（組をまたいでそろえること・用語・見た目）を読む。Issue の本文とほかのコメントも全部読む（コメントのほうが新しい）。
- モックや Issue の本文とレビューが食い違うときは、レビューを優先する（モックは作り直していない）。
- 判定が「オーナーの判断が要る」の Issue（#214・#222・#226・#239）は、判断が Issue のコメントに出るまで着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進める。
- そのあとで、モックの該当の画面（Issue の「モック」の節）と、Issue の「freee での流れと判断の材料」を見てから作る。
- この組に効くレビューの要点（#217 より）:
  - 給与の中は 従業員（台帳・入社・退社・役員）／毎月（計算・勤怠・明細の配付）／年次（住民税・年末調整・算定基礎などの手続き）の 3 つに分け、その中で選ぶ。タブを 8 つ以上 1 列に並べない。
  - 本人の画面には、組 D が置く 4 つの入口（申請・給与明細・年末調整・登録情報）の中に作り、入口を足さない。入社の入力はナビに足さない。
  - 新しい作業（入社の入力の確認・明細の公開など）は要対応に出し、ナビ項目を増やさない（`action-center.ts` は組 B の持ち主。1 行で足す）。

## 待つ条件

- 「待つ」に書いた Issue が main に merge されるまで、その Issue には着手しない。待つ間は、この組の次の Issue のうち待ちのないものを先に進めてよい。
- 組の中は順に進める。前の PR がレビュー待ちの間に次へ進むときは、触るファイルが重ならないことを確かめるか、前のブランチから切る。
- J2 は S0（#221）が main に入ってから（22 の冒頭を同時に直さない）。
- J1 は H4（#222）の暗号化の部品が main に入ってから。本人の画面での入力（`me/onboarding`）だけは H3（#224）を待ち、経理の入力・届出の元データ・期限は先に作ってよい。
- J5・J6 は H3・H5（組 D）が main に入ってから。中身は組 D の殻の中（`me/payslips`・`me/year-end`）に作る。
- J2（#232）で入社日 `hiredOn` と月の途中の日割りを入れる。J1・J7 はこの列を使う。
- J7（#237、役員の就任と役員報酬）は J2・J1 の後。使用人兼務役員はオーナーの判断を Issue のコメントで受ける。判断が出るまでは範囲外（推奨）として作る。
- 給与の計算は `packages/payroll` のゴールデンテストを壊さない。料率・税額表は架空の従業員で確かめる。

## 触ってよい領域

- `packages/payroll/**`
- `packages/db/src/{payroll,payroll-yearend}.ts`
- `apps/web/app/(app)/payroll/**`
- `apps/web/app/me/{payslips,year-end,onboarding}/**`（新。組 D の殻の中）
- `apps/web/lib/pdf/payslip*`
- `docs/design/22-payroll.md`
- `packages/payroll/src/officer-pay.ts`（新。J7）
- Prisma のモデル（この組が持ち主）: Employee、PayrollRun、PayrollBonusRun、Allowance（新）、EmployeeAllowance（新）、AttendanceSummary（新）、ResidentTaxYear（新）、YearEndDeclaration（新）

## 触らない領域（ほかの組の担当）

- 組 A（報告）: `packages/reports/src/{trial-balance,monthly,general-ledger,segments,cashflow-forecast,aging（新）,budget（新）}.ts`、`packages/reports/src/exports/**`、`apps/web/app/(app)/reports/**`、`packages/db/src/{reports-query,recurring,aging-query（新）,budgets（新）}.ts` ほか
- 組 B（証憑・固定資産・取引の記録・点検）: `apps/web/app/(app)/documents/**`、`apps/web/app/(app)/entries/**`、`apps/web/app/(app)/closing/**`（固定資産・月次確認）、`apps/web/app/(app)/statements/**`（E3 だけ） ほか
- 組 C（取引先・支払・申告）: `apps/web/app/(app)/settings/partners/**`、`apps/web/app/(app)/settings/fiscal-years/**`、`apps/web/app/(app)/payables/**`、`packages/db/src/{payables,settings,transfer-batches（新）,payment-requests（新）}.ts` ほか
- 組 D（人・権限・申請）: `docs/design/00・01・05・06・08・09・23`（S0・H 系）、`apps/web/lib/{authz,actor}.ts`、`apps/web/proxy.ts`、`apps/web/components/app-shell/nav-items.ts` ほか
- 要るときは自分で直さず、持ち主の組の Issue にコメントで頼む。

## Prisma の schema と migration

- `packages/db/prisma/schema.prisma` は 1 ファイルなので、モデルの持ち主を組で決める（組と順番の表の「Prisma のモデル」）。自分の組のモデルだけを直す。
- 新しいモデルは、自分の組の既存のモデルの直後に置く。ファイルの末尾には足さない（末尾は全員がぶつかる）。
- ほかの組のモデルに足してよいのは、Prisma が求める逆の関連の 1 行（そのモデルの関連の並びの最後）だけ。列は足さない。要るときは持ち主の組の Issue にコメントで頼む。
- migration は 1 PR に 1 つまで。名前は `<時刻>_<Issue番号>_<内容>`。ほかの PR の migration は直さない。
- merge の直前に main を取り込む。main に自分の migration より新しい時刻の migration が入っていたら、自分の migration を消して `prisma migrate dev` で作り直す。
- 列は足すだけにする。消す・名前を変えるときは、先に設計書と決定を直し、2 つの PR に分ける。
- migration を含む PR は、マージ担当が 1 本ずつ merge し、本番へ反映する（本番の migration は `scripts/deploy.sh` が `prisma migrate deploy` で流す）。

## 共有のファイル（決まった形でだけ足す）

- `packages/db/prisma/schema.prisma`: 持ち主はモデルごとに各組（組と順番の表）。逆の関連の 1 行だけ。
- `packages/db/src/calendar.ts` の `CALENDAR_RULES`: 持ち主は組 E。組 C（F3・G2）が自分の期限の規則を足す。自分の組の区画（`// 組 C` のコメントの下）にだけ足し、ほかの行は動かさない。
- `packages/db/src/action-center.ts`: 持ち主は組 B。組 C（F5・I4）・組 D（I3・H5）・組 E（J1・J5）が要対応の種類を足すときは、集める関数を自分の組のファイルに書き、`loadActionCenter` に 1 行で足す。件数は今その人が動ける行だけで数え、役割ごとに自分の行だけを出す（05 §2.2）。
- `apps/web/components/app-shell/nav-items.ts`: 持ち主は組 D。ナビ項目は増やさない（新しい作業は要対応に出す。#217 のレビュー）。入口がどうしても要るときは、組 D の Issue にコメントで頼む。
- `apps/web/app/me/**`（本人の画面）: 持ち主は組 D（殻・nav・申請）。本人の画面の入口は 申請・給与明細・年末調整・登録情報 の 4 つまで（#217 のレビュー）。組 E は `me/payslips`・`me/year-end`・`me/onboarding` の中だけを作り、入口を足さない。殻と nav は直さない。
- `packages/db/src/index.ts`・`packages/db/src/seed.ts`: 持ち主は各組。export と種のデータを、関連する行の隣（自分の組の区画）に足す。末尾には足さない。
- `docs/design/00`・`05`・`08`・`09`: 持ち主は組 D（S0）。08 は S0 のあと組 C（G1）が直す。09 の判断事項は、決定した Issue の組が自分の行を 1 行だけ足す・直す。ほかは直さない。
- `docs/design/22-payroll.md`: 持ち主は組 E。S0（組 D）が冒頭の前提を先に直す。J2 はそのあとに着手する。
- `docs/design/23-users-and-expenses.md`: 持ち主は組 D。E2（組 B）は I3 が main に入った後に役割の表だけを直す。

## ブランチと PR

- 1 Issue = 1 ブランチ = 1 PR。ブランチは main から切り、名前は `codex/<Issue番号>-<短い英語>`。
- PR 本文に `Fixes #<Issue番号>`（Issue の一部だけなら `Refs #<Issue番号>`）。PR は Ready for review で出す（draft にしない）。PR・Issue のコメントは日本語。
- 仕様を変えるときは、設計書（`docs/design/`）を先に直し、決定を `docs/decisions/` に 1 件 1 ファイルで残す。
- 対象のテストを実行する。`packages/ledger` の不変条件テストと取込パーサのゴールデンテストを壊さない。テスト必須の変更で実行できなかったら、理由を PR に書く。CI を緑にする。
- merge と本番への反映は自分でしない。マージ担当が main から 1 本ずつ行う。

## 本番への反映後に確かめること

- merge と反映の後、Issue の「本番への反映後に確かめること」を確かめ、結果を Issue にコメントする。本番の画面に入れないときは、確かめる手順をコメントに書いてオーナーに頼む。
- テストのデータは架空の名前と額で作り、終わったら取り消す（反対仕訳・取消）。会社の実データを書き換えない。

- #232 J2: 本番で給与の支給の画面が表で開き、手当・控除の列が出て、前月との差が出ること。月の途中で入社したテスト用の従業員（架空）の基本給が日割りで出て、社会保険料は日割りされないこと。確定した仕訳の合計が表の合計と一致すること（テストの支給は確定しない）。
- #231 J1: 本番でテスト用の入社の依頼を出し、本人の画面で入力し、経理が取り込めること。入社の流れに 前職の源泉徴収票・住民税の切替・扶養控除等申告書の案内が出て、期限の一覧に資格取得届の期限が出ること。
- #237 J7: 本番でテスト用の架空の役員を期の途中の就任日で登録し、期限の一覧に 役員変更の登記（就任から 2 週間）・資格取得届（5 日）が出て、就任の後に役員報酬の額を変えると定期同額の警告が出ること（テストの役員は無効にする）。
- #235 J5: 本番で給与明細を公開し、本人の画面で自分の明細だけが見え、未読の人の一覧が出ること。
- #233 J3: 本番で勤怠の集計の CSV を取り込み、割増の額が支給の表に出ること。
- #234 J4: 本番で住民税の年度の表に 12 か月の額が出て、納付の内訳の合計が預り金〔住民税〕と一致すること。
- #216 G3: 本番で 給与 › 届出と更新 に算定基礎の候補の等級と年度更新の賃金総額が出ること。
- #236 J6: 本番でテスト用の従業員が年末調整の申告を入力・提出し、経理が確認して年税額が出ること。

## 守ること

- このリポジトリは公開。会社の実データ・法人番号・口座番号・インボイス登録番号・Stripe のアカウント ID・内部 URL・秘密・個人情報を、コード・文書・Issue・PR・テストのフィクスチャに書かない。例は架空の値を使う。
- `AGENTS.md` の台帳の規則: 仕訳は貸借一致。登録後の仕訳は書き換えず、反対仕訳と新しい仕訳で訂正する。締めた期間には登録しない。削除は論理削除だけ。すべての変更を監査ログに残す。金額は JPY の整数（小数・浮動小数を使わない）。
- UI は `docs/design/05-ui-ux.md` に従う（骨格の語は漢語の名詞句、CTA は結果を表す動詞、内部の識別子を見せない）。
- 用語をそろえる（#217 のレビュー）: 申請する（提出するは使わない）／承認者（上長は設定でだけ使う）／立替精算（経費精算と言わない）／経費の種類（「経費科目」は使わない。申請者と承認者の画面に勘定科目と税区分を出さない）／申請の状態は 下書き・承認待ち・差戻し・支払待ち・支払済み・却下・取消済み／資金繰り（見方は 実績と予定・計画・予実）。
- 新しい作業は要対応に出し、ナビ項目も別の受信箱も増やさない。同じものの入口は 1 つにし、ほかはそこへのリンクにする。
- 見た目: 枠を重ねたカードや塗りの面を作らず、余白と見出しで区切る（05 §3）。モックの注記の青い囲み・枠・番号の色（`--note`）は 05 の token にないので使わない。注記は muted の文字と線、焦点は primary だけで表す。
- 囲み（callout）に左の縦罫線（`border-left`・`border-inline-start` などで片側だけに引く色の線）を使わない。囲まずに、小さなアイコンと太字の見出しの 1 行と本文を余白で区切る。警告の色はアイコンと見出しの文字だけに使う。どうしても囲むときは、4 辺とも同じ薄いグレーの 1px の線にする。
- GitHub の操作は `ghN`（gh-account niho3）で行う。素の `gh` は collaborator でないアカウントになり、ラベル付けや PR の作成が落ちる。
- 実装をほかの CLI に任せない。自分で編集し、自分で確かめる。
- 直すところに気づいた Issue（自分の組でなくても）には、コメントで残す。
````

