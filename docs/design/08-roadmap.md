# 08. ロードマップ

第 1 期（設立 2026-11 〜 2027-03-31）の月次運用を v1、第 1 期の決算と請求を v2、1 社・JPY・従業員 10 人までの給与・申請・権限を v3（マルチテナントなし） とします。Epic と Issue は GitHub（`niho-life/niho-finance`）に置き、ここでは分割と順序だけを示します。

## 1. マイルストーン

| 時期 | 節目 | 到達点 |
| --- | --- | --- |
| 2026-10 末 | M0 設計 | 設計書とリポジトリ、Epic / Issue |
| 2026-11 中 | M1 骨格 | モノレポ・DB・認証・設定画面。設立日の開始仕訳を登録できる |
| 2026-12 中 | M2 台帳と明細 | CSV と Stripe の取込、明細の片付け、ルール、取引の手入力。11 月分を締められる |
| 2027-01-15 前後 | M6 v3（必須分を前倒し） | 10 人で使うために欠かせない給与・入退社・立替精算・承認・権限を本番へ反映（[全体計画 #217](https://github.com/niho-life/niho-finance/issues/217)） |
| 2027-01 末 | M3 証憑と報告 | 証憑の保存と検索、試算表・月次推移・セグメント PL・帳簿・書き出し。本番配備・バックアップ・期限通知 |
| 2027-03 末 | M4 決算の準備 | 固定資産・決算整理・締め・決算書 PDF・財務諸表 CSV・消費税集計 |
| 2027-05 末 | 第 1 期 申告 | 自社で決算書と申告用データを用意し、税理士に申告書の作成・提出をスポットで依頼（[09 D6](09-decisions.md)） |
| 2027-06 | M5 請求と連携 | 見積・納品・請求、入金消込、銀行 API、読み取り、資金繰り |
| 2027-06〜11 | v3 後続 | 住民税の年度更新・算定基礎・年末調整などを各手続の期限に合わせて整備 |

## 2. v1 の Epic 分割（Epic [#1](https://github.com/niho-life/niho-finance/issues/1)）

Issue は 1 セッションで終わる粒度に切ります。依存は上から下。

| # | Issue | 内容 | 依存 |
| --- | --- | --- | --- |
| S1 [#2](https://github.com/niho-life/niho-finance/issues/2) | 基盤 | モノレポ、`packages/ledger` の骨格と不変条件テスト、Prisma schema（01 の全エンティティ）、ローカル起動、CI | — |
| S2 [#3](https://github.com/niho-life/niho-finance/issues/3) | 設定と初期化 | 事業所・会計期間・勘定科目（標準テンプレート）・税区分・セグメント・口座・取引先の設定画面。設立時の開始仕訳ウィザード | S1 |
| S3 [#4](https://github.com/niho-life/niho-finance/issues/4) | 台帳の操作 | 仕訳の登録・取消・訂正、連番、締め（月次ロック）、監査ログ、取引画面（収入・支出・振替・伝票） | S1, S2 |
| S4 [#5](https://github.com/niho-life/niho-finance/issues/5) | 明細の取込 | CSV パーサ（銀行 2〜3 形式・カード 1〜2 形式、ゴールデンテスト）、取込画面、重複排除、Stripe 同期（2 アカウント、balance transaction → 明細） | S2 |
| S5 [#6](https://github.com/niho-life/niho-finance/issues/6) | 明細の片付け | 明細画面（登録・振替・無視・一括・キーボード）、推定とルール、口座間振替の候補、Stripe 入金と銀行入金の照合 | S3, S4 |
| S6 [#7](https://github.com/niho-life/niho-finance/issues/7) | 証憑 | アップロード（PC・スマホ）、GCS 保存、SHA-256、検索要件のメタデータ、仕訳・明細への紐づけ、無効化、事務処理規程のテンプレート | S3 |
| S7 [#8](https://github.com/niho-life/niho-finance/issues/8) | 報告と書き出し | 試算表・月次推移・セグメント損益・現預金・仕訳帳・総勘定元帳、CSV / PDF、freee・弥生形式と beancount の書き出し、ホーム | S3, S5 |
| S8 [#9](https://github.com/niho-life/niho-finance/issues/9) | 配備と運用 | Cloud Run・Cloud SQL・GCS・IAP・Secret Manager・Scheduler、日次バックアップ、期限通知、税務カレンダー、復元手順 | S1〜S7 |

S1 → S2 → S3 と S4 は並行可 → S5 → S6 と S7 は並行可 → S8。

## 3. v2 の Epic（[#10](https://github.com/niho-life/niho-finance/issues/10)）

| Issue | 内容 |
| --- | --- |
| 決算整理と固定資産 | 固定資産台帳、減価償却の予定表と仕訳、前払・未払・貯蔵品、法人税等の計上、期末の締めと翌期の開始残高（導出） |
| 決算書と申告用データ | 開始貸借対照表、BS・PL・株主資本等変動計算書・個別注記表・事業報告・附属明細書の PDF、国税庁の財務諸表 CSV（HOT010）、勘定科目内訳明細書 CSV、別表十六(七) の明細、償却資産申告書の元データ、消費税集計、決算公告用 HTML、株主総会の同意書面のひな形 |
| 請求 | 見積・納品・請求（適格請求書の様式）、PDF、メール送付、入金消込、Stripe 支払いリンク（任意） |
| 連携の強化 | 銀行 API、領収書の読み取り（LLM）、登録番号の照合（国税庁 API）、定期取引と資金繰り予測 |

## 4. v3 の Epic

10 人運用の進行と依存は [#217](https://github.com/niho-life/niho-finance/issues/217) で管理する。従来の [#11](https://github.com/niho-life/niho-finance/issues/11) を統合して閉じるかはオーナー判断。

| Issue | 内容 |
| --- | --- |
| 給与と社会保険 | 役員報酬・給与の計算（源泉・社会保険・住民税）、給与明細、納付の仕訳、年末調整と法定調書の元データ |
| 経費精算と複数ユーザー | 従業員の本人画面と立替精算、上長 1 人の承認、経理による支払、通知、税理士の閲覧 |
| 申告の補助 | 第 2 期以降の自力申告に向け、別表四・五（一）の申告調整の下書き [#242](https://github.com/niho-life/niho-finance/issues/242)、eLTAX の課税標準と均等割 [#243](https://github.com/niho-life/niho-finance/issues/243)、法人事業概況説明書の元データ [#244](https://github.com/niho-life/niho-finance/issues/244) を整備。月次・決算 › 決算の「申告に入力する値」と「書き出す」にまとめる（[17 §13](17-financial-statements.md)） |

## 5. NIHO アプリ側で要る変更

本リポジトリの範囲外。該当時に niho-app に Issue を立てる。

- インボイス登録した場合: 会員向けの領収書・請求書に登録番号と税率別の表記を加える。
- 自社拠点への application fee を 0 にする、または内部取引として識別できる metadata を付ける。
- NIHO株式会社の法人アカウントを新設し、NIHO アプリの決済を移転する（platform の作り替え、連結アカウントの再接続、顧客と決済手段のコピー、Webhook と鍵の再発行、自社拠点の application fee を 0 に）。[D4](../decisions/2026-10-28-stripe-new-corporate-account.md)・[D5](../decisions/2026-10-28-own-spot-application-fee-zero.md)
