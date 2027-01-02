# 版の署名と公開

仕組みは [38 §4](../design/38-security.md#4-壁-3-署名した版と安全の直し)、会社での導入と更新は配布物の README にある。

## 最初の準備

鍵を作るときと初めて公開するときは、それぞれ先にオーナーの承認を取る。

1. GitHub の environment `release` を作る。承認者をオーナーにし、自分が始めた実行の承認と管理者の迂回を禁じる。使える先を `vX.Y.Z` の札と main に限る。
2. 枝 `release/*` を、[main のルールセット](../../.github/main-ci-ruleset.json) からマージキューを除いた決まりで守る（キューは名前の型で選んだ枝に使えないため、別のルールセットにする）。札 `v*` を作れる人を絞る。
3. 根の鍵と版の鍵（どちらも Ed25519）を、通信しない端末で別々に作る。根の秘密鍵は暗号化して 2 か所に保管し、GitHub には置かない。版の秘密鍵は environment の secret `RELEASE_KEY` に PEM 形式で入れる。
4. 「鍵の一覧」の手順で一覧を作り、environment の変数に入れる。
5. 購入時の文書に、根の公開鍵の指紋、確かめる道具のハッシュ、CPU ごとの Node のハッシュを載せ、配布物とは別に渡す。Node のハッシュは公開の仕事 `base` が作る `pins.json` にある。

## 鍵の一覧

1. 作業者だけが読めるフォルダに、根の秘密鍵を `root.key`（権限 0600）、版の公開鍵を `release.pem` として置く。
2. そのフォルダで `node <ソース>/scripts/release/keys.mjs <通し番号> release.pem` を実行する。通し番号は前回より大きくする。複数の鍵を許すときはファイル名を続けて並べる。
3. 表示された指紋を控えと照らす。できる物は `root.pem`・`keys.json`・`keys.sig`。
4. 3 つを改行なしの Base64 にし、変数 `ROOT_PUBLIC`・`RELEASE_KEYS`・`RELEASE_KEYS_SIG` に入れる。

鍵の一覧は 1 年で切れる。切れる前に、通し番号を上げて作り直す。

## 公開

1. `package.json` と `CHANGELOG.md` の版をそろえ、必須の検査を通す。
2. environment の変数 `RELEASE_ALLOWED` に公開する版（`X.Y.Z`）、`RELEASE_SECURITY` に安全の直しなら `yes`、ほかは `no` を入れる。初めての版だけ `RELEASE_FIRST=yes` も入れる。
3. 検査を通ったコミットに札 `vX.Y.Z` を付ける。`release.yml` が動く。
4. 1 回目の承認で、許可・鍵・更新元を確かめ、機能の組（`scripts/release/sets.txt`）と CPU ごとにイメージを作る。更新元と移行の有無は、前の版の移行の一覧と比べて決まる。
5. 証明と部品の一覧を見て、2 回目の承認をする。証明を照らして署名し、GitHub Release に一覧と設定一式を置く。
6. 初回は GitHub Container Registry の各パッケージを公開にする。別の端末で `niho-office update --check` を通す。
7. `RELEASE_ALLOWED` と `RELEASE_FIRST` を消し、版・通し番号・承認者・次の期限を記録する。

## 期限の延長

版の一覧は 90 日で切れる。切れる 14 日前までに新しい版が無ければ、`RELEASE_ALLOWED=refresh` にして main から `refresh-releases.yml` を動かし、承認する。中身は同じで、通し番号と日付だけが進む。終わったら変数を消す。

## 鍵の交換と漏れたとき

- 版の鍵: 新しい公開鍵だけを載せた鍵の一覧を根の鍵で作り、secret と変数を入れ替えて、一覧を出し直す。古い鍵は捨てる。
- 版の鍵が漏れたとき: 先に `RELEASE_ALLOWED` を消して進行中の公開を止める。公開済みの一覧と通し番号を控えと照らしてから、上の手順で入れ替える。
- 根の鍵が漏れたとき: 更新を止め、オーナーが新しい根の鍵を承認する。新しい指紋を別の経路で会社に渡し、管理者が `/opt/niho-office/tools/root.pem` を入れ替える。通し番号は引き継ぐ。
- サーバーの記録（`/opt/niho-office/state/state.json`）が壊れたとき: 会社の控えを取り、`/opt/niho-office` と `/usr/local/bin/niho-office` を消して導入からやり直す。データは残る。
