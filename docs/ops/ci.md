# CI と main の保護

## 検査の実行時間

`check` は各構成の書き出し検証も実行する。複数の PR が同時に動くと検証の終盤で 20 分を超えることがあるため、上限を 45 分とする。

## main の保護

[main 用のルールセット](../../.github/main-ci-ruleset.json)で、次を守る。名前は `niho-finance main CI`。

- 直接の push、強制 push、削除を禁止する。
- GitHub Actions の `check`、`db`、`image`、`pr-base`、`smoke` の成功を要求する。
- マージは GitHub のマージキューで行う（[決定記録](../decisions/2027-01-02-merge-queue.md)）。

設定を変えられるのは、リポジトリの管理者だけ。ルールセットがまだ無いリポジトリでは、追加した CI が main 向けの PR で一度すべて成功したことを確認してから、Settings › Rules › Rulesets の New ruleset › Import a ruleset でこのファイルを取り込む。

独自の本番ホスト名があるときは、小文字のホスト名を末尾のドットや改行なしで SHA-256 に変換し、Actions のリポジトリ変数 `NIHO_FINANCE_PRODUCTION_HOST_SHA256` に登録する。複数の値は空白またはカンマで区切る。

### マージキューへの切り替え

`.github/workflows/ci.yml` の `merge_group` が main に入ってから行う。先に切り替えると、キューの検査が始まらず、どの PR もマージできない。

1. Settings › Rules › Rulesets で `niho-finance main CI` を開く。
2. Require merge queue にチェックを入れ、追加の設定を次の値にする。

   | 画面の項目 | 値 | ファイルの項目 |
   | --- | --- | --- |
   | Merge method | Squash and merge | `merge_method` |
   | Build concurrency | 3 | `max_entries_to_build` |
   | Minimum group size | 1 | `min_entries_to_merge` |
   | Maximum group size | 5 | `max_entries_to_merge` |
   | Wait time to meet minimum group size | 5 分 | `min_entries_to_merge_wait_minutes` |
   | Require all queue entries to pass required checks | オン | `grouping_strategy` の `ALLGREEN` |
   | Status check timeout | 120 分 | `check_response_timeout_minutes` |

3. Require status checks to pass の追加の設定で、Require branches to be up to date before merging のチェックを外す。5 つの検査はそのまま残す。
4. Save changes を押す。
5. PR を 1 件キューに入れる。Actions に `merge_group` の実行が現れ、5 つの検査が成功し、PR が main に入ることを確認する。

画面の代わりに、管理者の GitHub CLI でファイルの内容を反映してもよい。

```sh
id=$(ghN api repos/niho-life/niho-office/rulesets --jq '.[] | select(.name == "niho-finance main CI") | .id')
ghN api "repos/niho-life/niho-office/rulesets/$id" --method PUT --input .github/main-ci-ruleset.json
```

### 元に戻す

1. キューに PR が残っていないことを確認する。
2. 同じルールセットで Require merge queue のチェックを外し、Require branches to be up to date before merging にチェックを入れて、Save changes を押す。
3. `.github/main-ci-ruleset.json` から `merge_queue` の規則を除き、`strict_required_status_checks_policy` を `true` に戻す PR を作る。

`ci.yml` の `merge_group` は、キューを使わない間は動かないので、残してよい。

### キューでのマージ

- レビューの指摘を読んだら、PR の画面で Merge when ready を押すか、`ghN pr merge <番号>` を実行する。検査の途中で行うと、必須の検査が通った時点でキューに入る（リポジトリの設定の Allow auto-merge を入にしておく）。レビューの指摘が残っていても止まらない。
- ほかの PR が先に入っても、main を取り込み直さない。取り込むのは競合したときだけ。
- キューでは、main と、先に並んだ PR の変更を合わせた状態で、PR ごとに検査する。落ちた PR はキューから外れ、後ろの PR は検査をやり直す。直してから、もう一度キューに入れる。
- 先頭への割り込みは、並んでいる PR すべての検査をやり直させる。急ぎの修正だけに使う。

## 検査

- main の push とマージキューの検査は、1 回ごとに別のグループで動かす。PR の同じ番号の古い実行は取り消す。
- migration 検査は PR の base と合成後のコミットを比較する。マージキューでは、キューでの一つ前のコミットと比べる。適用済みファイルの変更と削除を拒否する。時刻の重複は新規追加が関わる組だけを落とす。空のDBへの適用後、`db:check-schema` を実行する。
- 公開 API の互換は、検査するコミットの土台（`HEAD^1`。PR では検査を始めた時点の main、キューでは一つ前のコミット）と比べる。後から main に入った変更とは比べない。手元では `origin/main` と比べる。
- 依存ライブラリは `npm audit` で調べる。Next.js は、共通の脆弱性データベースへの登録を待たずに気づけるよう、提供元のリポジトリの告知と `package-lock.json` の版も照らす（`scripts/ci/check-next-advisories.mjs`）。修正版が出ているのに古いときだけ落ちるので、その版へ更新する。
- 土台のPRが閉じたときは、子PRの base を main に変更し、CIを実行する。main 以外を base とするPRでは、CI開始時にGitHub APIで土台の状態を照合する。土台が閉じると、完了済みの成功を残さないよう、子PRの `pr-base` を再実行する。再実行の完了前や古いPRに対しては、マージ前に土台の状態を確認する。

機能別アプリの配布検証では、版の切り替えに伴うバックアップサービスの再起動中は、起動を待ってから控えを作成する。バックアップ処理自体の失敗は検証の失敗として扱う。
- 煙テストは `niho_finance_ci_smoke` という名前のローカルDBにだけ架空データを登録する。 `npm run db:migrate`、`npm run db:seed`、`npm -C apps/web run build` をこのDBに対して実行してから、`npm -C apps/web run test:smoke` を実行する。動的ページを追加したときは、対応する架空データを煙テストに足す。
- 公開データの許可リストは、値とファイルの組のハッシュを記録する。Gitleaks の検出は、確認済みの架空テスト入力の行全体とパスの組だけを許す。許可リストの追加は、値の出所と架空であることをレビューする。
- 機能別のアプリの検査（`feature-app`）は、PR とマージキューでは動かさない。Actions の `feature-apps` を手動で始める（[決定記録](../decisions/2027-01-03-feature-app-manual.md)）。
  - 始めるのは、1 機能だけのアプリを配る前と、書き出し（`scripts/features`）や会社専用の処理の仕組みを変えたとき。
  - `ghN workflow run feature-apps.yml --ref <枝>` で全機能、`-f feature=attendance` を足すと 1 機能だけを検査する。枝に `feature-apps.yml` が無いときは、先に main を取り込む。
