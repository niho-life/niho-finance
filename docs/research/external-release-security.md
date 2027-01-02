# 外販に向けた安全性と認証

2026 年 12 月 28 日時点の提案。小規模法人が帳簿を預け、税理士が試算表の金額から仕訳と証憑までたどれることを目標にする。現在は [1 社専用](../design/00-overview.md) で運用する。以下は外販時の判断材料で、取得済みの認証や販売開始の告知を表すものではない。

## 今進めること

- [#475](https://github.com/niho-life/niho-finance/issues/475) で SECURITY ACTION 二つ星の申込を完了する。会社の自己宣言で、申込前に自社診断と基本方針の外部公開を行う。問い合わせに応じてメール添付で提供できる状態も公開方法に含まれる。申込後は自己宣言 ID を確認し、年 1 回を目安に診断をやり直す。[IPA の手順](https://www.ipa.go.jp/security/security-action/twostar/)・[FAQ](https://www.ipa.go.jp/security/security-action/faq/)
- [#451](https://github.com/niho-life/niho-finance/issues/451) で端末の自動ロックと事故対応手順、[#452](https://github.com/niho-life/niho-finance/issues/452) でアクセス権限と通信経路を確認する。診断結果や実際の設定は非公開で保管する。
- 権限変更、配備、障害対応、復元訓練の記録を残す。既存の [脆弱性診断](../ops/security-review.md) と [復元手順](../ops/restore.md) を使い、実施日、対象の版、結果、修正後の確認を追えるようにする。

## 初めて他社に提供する前に確かめること

初期案は顧客ごとに独立した環境を用意し、銀行明細は顧客が取得した CSV で取り込む。共用環境への移行は [#93](https://github.com/niho-life/niho-finance/issues/93) で別途検討する。

| 確認すること | 確認方法 |
| --- | --- |
| 顧客ごとの分離 | 架空の 2 社で、片方の利用者や実行用 ID がもう一方の帳簿、証憑、書き出し、バックアップを読めず、変更もできないことを確認する。定期処理や復元先も含める。 |
| 利用者の権限 | 個人ごとの ID と二要素認証を使う。役割ごとの閲覧・操作を確認し、退職や契約終了後は既存のログイン状態でもアクセスできないことを確かめる。 |
| 帳簿の正しさ | 試算表から総勘定元帳、仕訳、証憑までたどる。訂正前後の仕訳と操作した人・日時が分かり、締めた期間の登録が拒否されることを確かめる。 |
| 復旧 | 顧客ごとのバックアップを隔離した環境に復元し、試算表と証憑の対応を照合する。戻せる時点と復元にかかった時間を記録する。 |
| 外販版の診断 | 外部の専門家に認証・権限・ファイルの取扱いを含む診断を依頼し、修正した箇所を再確認する。社内で行った診断と区別して記録する。 |

顧客向けには、権限管理、仕訳の変更履歴、バックアップと復元、事故時の窓口を 1 ページにまとめる。対象サービスと確認日を示し、利用者側の設定が必要な項目を明記する。

GMO あおぞらネット銀行のプライベートアクセスは自社口座向け。顧客の委託で口座情報を取得して提供する場合は、参照系でも電子決済等代行業に該当し得る。自動連携を提供する前に、自社登録か登録済み事業者との提携かを検討し、委託・取得・提供を誰が担うかに応じて登録の要否と銀行の接続条件を確認する。[銀行の接続方針](https://gmo-aozora.com/baas/api-cooperation/provisionpolicy.html)・[金融庁の登録案内](https://www.fsa.go.jp/common/shinsei/dendai/index.html)

## 認証と保証報告書の優先順位

| 段階 | 候補と判断基準 |
| --- | --- |
| 小規模法人・税理士向け | 最初の有料候補は [JIIMA 電子帳簿ソフト法的要件認証](https://www.jiima.or.jp/certification/denshichoubo_soft/tetsuduki/)。帳簿の作成・保存を行う会計パッケージの新規審査料は非会員で税別 50 万円。 |
| 電子請求書や明細の保存を主力にする | [JIIMA 電子取引ソフト法的要件認証](https://www.jiima.or.jp/certification/denshitorihiki/tetsuduki/) を追加する。非会員の新規審査料は税別 40 万円。 |
| 法人の調達要件に対応する | 開発・運用・顧客対応を含む範囲で [ISMS（ISO/IEC 27001）](https://isms.jp/isms.html) を検討する。クラウド固有の管理策を求められたら [ISO/IEC 27017 に基づく認証](https://isms.jp/isms-cls.html) を追加する。 |
| 上場企業・上場準備企業に提供する | 財務報告に関係する内部統制の設計と一定期間の運用を第三者が評価する SOC 1 Type 2 報告書を検討する。対象業務と評価期間を先に決める。 |

自社利用のみのシステムは [JIIMA の対象外](https://www.jiima.or.jp/certification/denshichoubo_soft/faq/)。外販版の仕様が固まったら [要件対応表](../ops/electronic-records-compliance.md) を機能チェックリストと照合し、顧客向けの操作説明書を整える。電子取引の保存は [訂正・削除の履歴と保存方式](https://www.jiima.or.jp/certification/denshitorihiki/faq/) を確かめる。導入企業側の設定や事務手続も [国税庁の案内](https://www.nta.go.jp/law/joho-zeikaishaku/sonota/jirei/r0807denshi/04.htm) に沿って説明する。

## 他社の公開例

- [freee 会計](https://www.freee.co.jp/faq/3wxxl37la/) は SOC 1 Type 2 を提供し、[トラストセンター](https://www.freee.co.jp/security/) でパスキーや二要素認証を説明している。[電子帳簿認証](https://corp.freee.co.jp/news/20260904freee_JIIMA.html) の対象製品も明示している。
- [マネーフォワード クラウド](https://biz.moneyforward.com/security/) は会計 Plus などの SOC 1 Type 2 と経費の SOC 2 Type 2 を、対象サービスと期間を添えて公開している。
- [バクラク](https://bakuraku.jp/security/) は ISO/IEC 27001 の認証範囲と SOC 1 Type 2 に加えて、第三者診断、二要素認証、IP 制限を説明している。
