# CI と main の保護

## 保護ルールの有効化

オーナーが、追加した CI が main 向けのPRで一度すべて成功したことを確認してから、リポジトリの Settings › Rules › Rulesets で [main 用のルールセット](../../.github/main-ci-ruleset.json) をインポートし、有効化する。名前は `niho-finance main CI`。直接・強制 push を禁止し、GitHub Actions の `check`、`db`、`image`、`pr-base`、`release-update`、`smoke` の成功を要求する。 GitHub CLI から登録する場合は、既存の同名ルールを確認した上で次を使う。

```sh
ghN api repos/niho-life/niho-finance/rulesets --method POST --input .github/main-ci-ruleset.json
```

設定後に main の有効ルールと必要な検査を確認し、Issue #366 にルールセット名を記録する。独自の本番ホスト名があるときは、小文字のホスト名を末尾のドットや改行なしで SHA-256 に変換し、Actions のリポジトリ変数 `NIHO_FINANCE_PRODUCTION_HOST_SHA256` に登録する。複数の値は空白またはカンマで区切る。

## 検査

- main は push ごとに別のグループで動かす。PR の同じ番号の古い実行は取り消す。
- [守りのファイル](../design/38-security.md#45-守りのファイル)を変える PR は、本文に次の形で記入する。本文の編集でも CI が動く。Dependabot の PR は、取り込む担当が記入する。

  ```markdown
  ## 安全の確認

  - 変える守り: ジョブの呼び出し元を確かめる
  - 断ることを確かめた試験: トークンなしの POST が 401 になることを確認
  ```

- migration 検査は PR の base と合成後のコミットを比較する。適用済みファイルの変更と削除を拒否する。時刻の重複は新規追加が関わる組だけを落とす。空のDBへの適用後、`db:check-schema` を実行する。
- 依存ライブラリは `npm audit` で調べる。Next.js は、共通の脆弱性データベースへの登録を待たずに気づけるよう、提供元のリポジトリの告知と `package-lock.json` の版も照らす（`scripts/ci/check-next-advisories.mjs`）。修正版が出ているのに古いときだけ落ちるので、その版へ更新する。
- 土台のPRが閉じたときは、子PRの base を main に変更し、CIを実行する。main 以外を base とするPRでは、CI開始時にGitHub APIで土台の状態を照合する。土台が閉じると、完了済みの成功を残さないよう、子PRの `pr-base` を再実行する。再実行の完了前や古いPRに対しては、マージ前に土台の状態を確認する。
- 煙テストは `niho_finance_ci_smoke` という名前のローカルDBにだけ架空データを登録する。 `npm run db:migrate`、`npm run db:seed`、`npm -C apps/web run build` をこのDBに対して実行してから、`npm -C apps/web run test:smoke` を実行する。動的ページを追加したときは、対応する架空データを煙テストに足す。
- 公開データの許可リストは、値とファイルの組のハッシュを記録する。Gitleaks の検出は、確認済みの架空テスト入力の行全体とパスの組だけを許す。許可リストの追加は、値の出所と架空であることをレビューする。
