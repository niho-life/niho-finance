# @niho-finance/db

Prisma schema、migration、仕訳の登録・取消（`postJournalEntry` / `voidJournalEntry`）、監査ログの追記を持つパッケージです。台帳の規則そのものは `@niho-finance/ledger` にあり、このパッケージは「1 トランザクションで検証 → 採番 → 登録 → 監査ログ」を受け持ちます。

## 設定と初期化（S2）

| ファイル | 内容 |
| --- | --- |
| `src/schemas.ts` | 書き込みの入力の Zod スキーマ（Server Action と共有）。メッセージは利用者向けの日本語 |
| `src/bootstrap.ts` | 標準データ（税区分・税率規則・セグメント・勘定科目テンプレート）の投入。冪等。seed もこれを使う |
| `src/settings.ts` | 事業所・会計期間・勘定科目・補助科目・税区分・口座・取引先・セグメント・タグの読み書き。書き込みは 1 トランザクションで監査ログつき。削除はなく無効化 |
| `src/opening.ts` | 開始仕訳の組み立て（純粋関数 `buildOpeningEntries`）・プレビュー・登録（`postOpeningEntries`。1 回だけ） |
| `src/setup.ts` | ウィザードの進捗を DB から導出（`getSetupProgress`）。保存する状態は「あとで」の 2 列だけ |
| `src/documents.ts` | 証憑（S6）の登録・項目の変更・無効化・差し替え・紐づけ・検索・紐づけの候補・索引簿・証憑の規程。同じ SHA-256 の再登録は既存を返す。削除はなく無効化（理由つき）と差し替え |

## 報告と書き出し（S7）

| ファイル | 内容 |
| --- | --- |
| `src/action-center.ts` | 要対応の行、分類別件数、待機中、ホームの急ぐ 3 件を同じ集合から取得する |
| `src/reports-query.ts` | 報告の入力（`loadReportSource`: 設定と全仕訳）、口座の明細の状態（`loadWalletStatus`）、書き出しの監査ログ（`recordExport` / `listRecentExports`）、証憑の索引とバックアップの入力（`loadDocumentsForArchive` / `loadBackupSource`）。集計そのものは `@niho-finance/reports` が行う |

## 配備と運用（S8）

| ファイル / コマンド | 内容 |
| --- | --- |
| `src/calendar.ts` | 期限の暦（07 §4）。規則 `CALENDAR_RULES` から会計期間ごとの `CalendarItem` を作る純粋関数 `buildCalendarItems`、冪等な同期 `syncCalendarItems`（未完了の項目を規則に合わせて作る・直す・規則から外れたら消す〔監査ログ `calendar_item.delete`〕。完了済みは触らない。源泉所得税などの納付は給与が作る）、通知の選択 `selectCalendarNotices`（7 日前・当日・超過を 1 回ずつ。`lastNotifiedOn` で抑止）と `markCalendarItemsNotified`。日付は名目（土日祝で動かさない）。期限の画面（24）の一覧 `listCalendarItems`（会計期間ごとに未完了と完了）、表示の状態 `calendarItemStatus`、完了の記録と取り消し `completeCalendarItem` / `reopenCalendarItem`（監査ログ `calendar_item.complete` / `.reopen`。給与の納付の期限は給与の画面で記録するので断る） |
| `src/backup.ts` | 日次エクスポート。`exportBackupSnapshot`（全テーブルを表名・列名のキーで、主キー順。bigint は文字列、日付は ISO）、`trialBalancesForBackup`（会計期間ごとの試算表）、両方を 1 つの REPEATABLE READ で読む `exportBackup`、空の DB への `restoreBackupSnapshot`（台帳のガードを通す: 仕訳は posted で入れて同じトランザクションで行を足し、取消と差し替えのリンクは後から更新）。表の順は `BACKUP_TABLES`（外部キーの順）、列の名前と型は Prisma の generator が出力するモデル定義から取る。モデルを足したら `BACKUP_TABLES` にも足す（足さないとエクスポートが失敗する） |
| `npm run db:restore -- <フォルダ>`（ルートから） | `scripts/restore-snapshot.ts`。`snapshot.json`・`trial-balance.json`（・`manifest.json`）のあるフォルダを `DATABASE_URL` の空の DB に復元し、試算表を再計算して突き合わせる。一致すれば `restore: OK` で exit 0、違えば差分の要点を出して exit 1。`manifest.json` があれば SHA-256 を先に確かめる |

書き込みの関数は `(db, input, { actor })` の形で、入力を Zod で検証し、規則に反すると `SettingsError`（`message` と `field`）を投げます。

## 取引（S3）

| ファイル | 内容 |
| --- | --- |
| `src/entries.ts` | 収入・支出・振替（`postSimpleEntry`。`buildSimpleEntry` で税込の金額を経理方式に合わせて分け、税抜経理は仮受・仮払消費税の行を足す）と伝票（`postVoucherEntry`）の登録、締め済みなら開いている最初の日付で反対仕訳を作る取消（`voidJournalEntryWithOpenDate`）、取消 → 新仕訳 → `replacedById` を 1 トランザクションで行う訂正（`correctJournalEntry`）、一覧（`listJournalEntries`）・詳細（`getJournalEntryDetail`）・履歴（`loadEntryHistory`）・フォームの選択肢（`loadEntryFormOptions`） |
| `src/closing.ts` | 締め（`closeFiscalYearThrough`。月末日か期の末日に進める / 戻す。戻すときは理由必須。監査ログ `fiscal_year.close` / `.reopen`）、候補の月末日（`listCloseOptions`）、影響する件数（`countEntriesBetween` / `previewFiscalYearClose`） |
| `src/audit-query.ts` | 監査ログの一覧（`listAuditLog`。対象・期間で絞り込み、対象を「仕訳 No. 12」の形で名付ける）。読むだけで監査ログは増えない |

台帳の規則に反すると `LedgerValidationError` を投げます。取引の書き込みは、各エラーにフォームの項目名（`field`。例: `entryDate`、`lines.0.segmentId`、訂正は `replacement.` 付き）を付けて返します。

## 明細の取込（S4）

| ファイル | 内容 |
| --- | --- |
| `src/imports.ts` | 取込できる口座（`listImportableWallets`）と取込形式の設定（`updateWalletImporter`）、CSV のプレビュー（`previewCsvImport`。何も書かない）と取込（`importCsv`）、履歴（`listImportBatches` / `getImportBatch`）。どの元でも使う明細の挿入（`insertWalletTransactions`。`(walletId, externalId)` で重複を数える）と、取込後の差し込み点（`finishImportBatch` が `afterImport` を呼ぶ唯一の場所。S5 のルール） |
| `src/stripe-links.ts` | Stripe の接続（アカウント ID と、鍵を置いた環境変数の名前。鍵そのものは持たない）と同期（`syncStripeWallet` / `syncAllStripeWallets`）。鍵がない・API の失敗は `ImportBatch.error` に残して結果で返す（throw しない） |
| `src/bank-links.ts` | 銀行 API（GMO あおぞらネット銀行）の接続（認可の保存・口座の選択・切断）と同期（`syncBankWallet` / `syncAllBankWallets`。3 日の重ね、`itemKey` の冪等、CSV との日付・金額の突合）。トークンは暗号化して口座に置き、失効は「再接続が必要」にして `ImportBatch.error` に残す（throw しない。[19](../../docs/design/19-bank-api.md)） |

取込は仕訳を作らず、明細を `pending` で入れるだけです。CSV の読み取りと Stripe の変換は `@niho-finance/importers`（DB を知らない）が受け持ちます。監査ログの action は `import_batch.import`・`import_batch.sync`・`wallet.update_importer`・`stripe_account_link.create` / `.update` / `.delete`、銀行 API の `wallet.authorize_bank` / `.connect_bank` / `.disconnect_bank` / `.require_bank_reauth` で、スナップショットに `fileBytes`・明細の `raw`・鍵・銀行のトークンと口座 ID は入れません。

## 生成と migration

`npm ci` の postinstall は、Prisma Client とバックアップ用のモデル定義を `src/generated/` に生成します。手動で再生成するときは、リポジトリ直下で `npm run db:generate` を実行します。Prisma CLI は `prisma.config.ts` から接続先を取得し、生成には `DATABASE_URL` は不要です。

migration は 2 種類を併用します。

| 種類 | 作り方 | 中身 |
| --- | --- | --- |
| 生成 | `schema.prisma` を直して `npm run db:migrate:dev -- --name <name>`（ルートから） | テーブル・列・索引・外部キー・enum |
| 手書き | `npx prisma migrate dev --create-only --name <name>`（`packages/db` で）で空の migration を作り、SQL を書く | トリガー・関数・CHECK 制約など Prisma が表せないもの |

- 生成 migration も、適用前に確かめたいときは `--create-only` を付けて SQL を読んでから `npm run db:migrate` で適用します。
- 手書きのトリガー・関数・CHECK 制約は Prisma の差分の対象外なので、後の `migrate dev` で消されません（`npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` が空になることで確かめられます）。代わりに、トリガーが参照する列を変えるときは、トリガーを直す migration も自分で足します。
- 適用済みの migration は書き換えません。直すときは新しい migration を足します。
- 新規 migration のフォルダ名は Prisma が秒単位の実時刻で生成します。手で丸めた時刻を付けず、追加前に同じ先頭14桁がないことを確認します。
- 空の検証用 DB に `npm run db:migrate` を適用し、ルートから `npm run db:check-schema` を実行すると、DB と Prisma の定義が一致するか確認できます。
- 本番・CI は `prisma migrate deploy`（`npm run db:migrate`）だけを使います。`migrate dev` と `migrate reset` はローカル専用です。`npm run db:migrate:dev` と `npm run db:reset` は成功後にクライアントを再生成します。`npm run db:reset` は続けて seed を実行します。

### 台帳のガード（`*_ledger_guards`）

| ガード | 内容 |
| --- | --- |
| `journal_line` | UPDATE / DELETE / TRUNCATE を拒否。行は同じトランザクションで仕訳を INSERT した直後にだけ足せる（登録済みの仕訳に行を足せない） |
| `journal_entry` | DELETE / TRUNCATE を拒否。UPDATE は取消（`status` posted → voided と `voided_at`・`void_reason`）と `replaced_by_id` の 1 回だけの設定に限る。ほかの列は既定で拒否（列を足したら、変えてよい列かをここで決める） |
| `audit_log` | UPDATE / DELETE / TRUNCATE を拒否（追記のみ） |
| `document` | DELETE / TRUNCATE を拒否。`storage_key`・`sha256`・`byte_size`・`mime` は変えられない。`voided` から他の状態へは戻せず、いったん入った `voided_at`・`void_reason`・`supersedes_id` は書き換えられない（`*_documents` で拡張）。CHECK `document_void_fields`: 無効なら `voided_at` と `void_reason` が必須、無効でなければ `voided_at` は空 |
| 貸借一致 | 仕訳ごとに行が 2 本以上で借方合計 = 貸方合計であることを COMMIT 時に検証（`DEFERRABLE INITIALLY DEFERRED` の constraint trigger） |
| CHECK | 金額 > 0、0 ≤ 税額 ≤ 金額、反対仕訳と取消元の対応、取消の列の整合、免税の期は税込経理、など |

ガードに当たると `ledger guard: ...` で始まるエラーになります。

## テスト

```sh
npm run test:unit   # DB を使わない単体テスト
npm run test:db     # DB のテスト（test/**/*.db.test.ts）
```

`test:db` は次の順で動きます（`vitest.db.config.ts` と `test/support/global-setup.ts`）。

1. `DATABASE_URL`（リポジトリ直下の `.env` か環境変数）から、テスト用の DB `<DB 名>_test`（例: `niho_finance_test`）を決める。`TEST_DATABASE_URL` で上書きできる。`DATABASE_URL` がなければ DB のテストはすべて skip。
2. テスト用の DB を DROP して作り直し、`prisma migrate deploy` をする。migrate しただけの状態を `<DB 名>_test_empty` と `<DB 名>_test_restore` に複製してから、テスト用の DB に seed をする。
3. テストを 1 ファイルずつ順に実行する（採番の並行性、ガード、登録と取消、シード後の試算表の恒等式、設定の読み書きと監査ログ、取引の登録・訂正・一覧、締めと監査ログの一覧、明細の取込と Stripe の同期、暦の同期、バックアップ）。`setup.db.test.ts` だけは空の DB（`emptyTestPrisma()`）でウィザードを最初から最後まで進める。`backup.db.test.ts` はテスト用の DB をエクスポートして `<DB 名>_test_restore`（`restoreTestPrisma()`）に復元する。ファイルどうしは DB を共有するため、各テストは自分の会計期間（第 1 期から離れた年）で動かす。
4. `DATABASE_URL` の DB は読むだけ。seed 済みなら、全会計期間で試算表の恒等式と連番を確かめる（未 seed なら skip）。
5. 終わったら `<DB 名>_test_empty` と `<DB 名>_test_restore` を DROP する（`<DB 名>_test` は次の実行まで残る）。

テスト用の DB を作り直すため、接続ユーザーには CREATEDB の権限が要ります（docker compose と CI の PostgreSQL は満たしています）。

## 接続先の決まり

- `src/env.ts` の `loadRootEnv()` が、リポジトリ直下の `.env` をプロセスごとに 1 回読みます。すでにある環境変数が優先です（CI、テストが子プロセスに渡すテスト用 DB の URL など）。
- 例外は `DATABASE_URL` だけです。環境の値が `niho_finance` / `niho_finance_*` および `NIHO_FINANCE_DATABASE_NAME` で指定した DB 以外を指していて `.env` の値がこのリポジトリの DB なら、`.env` の値に置き換えて警告を出します（シェルが別プロジェクトの `DATABASE_URL` を export している環境の罠を避けるため）。
- `prisma.config.ts`（`migrate` / `db` / `studio`）と `createPrismaClient()` は、DB 名が `niho_finance` か `niho_finance_*`、または `NIHO_FINANCE_DATABASE_NAME` と完全に一致する名前でなければエラーにします。別プロジェクトの DB に migration やテストを流さないためです。
