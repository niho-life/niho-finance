# 労働保険の年度更新（#524）

支給時の締め日を使い、後の設定変更で過去の賃金を移さない。導入前の加入状況は従業員台帳を参照する。合計記録を月ごとに推定配分しない。年度別の計算を給与パッケージに集約し、申告用の控えは `labor_insurance_year` に追記する。監査には年度と版を記録する。納付は期単位で確認し、給与の仕訳と同じ取引で登録する。

- [厚生労働省・継続事業用の手引](https://www.mhlw.go.jp/new-info/kobetu/roudou/gyousei/hoken/kakikata/keizoku.html) の 1・2・10 章に従い、支払いの確定日、千円・円未満の切り捨て、合算率、納期限を扱う。9 章の役員報酬を除き、12 章の人数は月別人数の合計を 12（年度の途中の成立は成立以後の月数）で割って切り捨て、最低 1 人とする。13 章の一般拠出金は労災の基礎額に 0.02/1000 を掛け、雇用保険だけの会社には掛けない。延納はできない。
- [厚生労働省・年度更新](https://www.mhlw.go.jp/bunya/roudoukijun/roudouhoken01/kousin.html) の 50〜200% の範囲は両端を含む。
- [厚生労働省・延納](https://www.mhlw.go.jp/www2/topics/seido/daijin/hoken/980916_3.htm) の条件で概算を分割する。割り切れない 1〜2 円は第 1 期に加え、充当は第 1 期から順に各期の額を上限に充てる（[厚生労働省・申告書の記入要領](https://www.mhlw.go.jp/new-info/kobetu/roudou/gyousei/hoken/2020/dl/hoken-07.pdf) 12〜13 ページ）。令和 8 年度の期限は 7 月 10 日・11 月 2 日・翌 2 月 1 日（[手引 2 章](https://www.mhlw.go.jp/new-info/kobetu/roudou/gyousei/hoken/kakikata/dl/keizoku-02.pdf)）。
- 第 3 段の参照先は [定時決定](https://www.nenkin.go.jp/service/kounen/hokenryo/hoshu/20121017.html)、[通勤手当 2582](https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2582.htm)、[2585](https://www.nta.go.jp/taxes/shiraberu/taxanswer/gensen/2585.htm)、[令和 8 年改正](https://www.nta.go.jp/publication/pamph/gensen/2026kaisei.pdf)。

2025 年度の確定には [神奈川労働局の雇用保険料率表](https://jsite.mhlw.go.jp/kanagawa-roudoukyoku/hourei_seido_tetsuzuki/roudou_hoken/hourei_seido/2024_00008.html) を年度更新専用に使う。月次給与の料率表の対象期間は維持する。

前年の記録を使うときは、その版の本人負担額を立替金から精算する。手で入れた申告済概算は、前払費用か法定福利費かを納付のときに選ぶ。乗り換えた会社には、納付した年に全額を費用にしていた帳簿が多いため。

預り金は、計算上の本人負担額ではなく、前年度の賃金から実際に控除した額で消す。控除は人・月ごとに端数を処理するので、総額から計算した額とは数円ずれる。計算上の額で消すと、残高が 1 円足りないだけで登録できない会社や、預り金が残り続ける会社が出る。前年度分の残高が足りないときは額を示し、利用者が法定福利費への計上を指定したときだけ進める。

画面を給与を扱う人に限る。初めは給与を扱わない経理にも合計を見せる案だったが、従業員が 1 人の会社では合計が個人の給与になり、共通の権限の判定にも例外が要るためやめた。
