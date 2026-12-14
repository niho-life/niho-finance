# Prisma 7 への更新と依存脆弱性の修正

## 状況

2026-12-15 の本番依存監査で、Prisma 6.19.3 から使われる `deepmerge-ts` と `effect`、Google Cloud Storage から使われる `fast-xml-parser` に既知の脆弱性が見つかった。Prisma 6 系には修正済みリリースがなく、Prisma 7.10.1 への更新が必要になった。更新後の依存監査では Prisma 側の `effect` と新たに含まれた `cross-spawn` にも該当する advisory が残ったため、Prisma の範囲に限定した npm overrides で修正版へ揃える。

Prisma 7 は PostgreSQL adapter、Prisma Config の URL、生成クライアントの配置を変更する。アプリはバックアップ生成・復元で Prisma の完全なモデル定義を使っているため、runtime client の簡略化された DMMF に置き換えると、主キー・列名・自己参照の判定を保てない。

## 決定

- `prisma`、`@prisma/client`、`@prisma/adapter-pg` を同じ `7.10.1` に揃える。PostgreSQL driver とその型も `packages/db` の依存に明示する。
- `prisma` と seed 用の `tsx` は migrate コンテナが使うため実行時依存にする。生成にだけ使う generator helper などは開発依存のままにし、生成後の migrate イメージから開発依存を除く。
- `@prisma/config` が固定する `effect` は `3.22.6` に scoped override する。Prisma の依存経路に含まれる `cross-spawn` は `foreground-child@3.3.1` の互換範囲内で `7.1.2` に scoped override する。Prisma 7.10.1 が使う `deepmerge-ts` は修正版 `8.0.2` にし、CI の `npm audit --omit=dev` で実行時依存を監査する。
- `prisma-client` generator の出力を `packages/db/src/generated/prisma` に置き、生成コードを除外設定に含める。アプリ内の Prisma import は `packages/db/src/prisma.ts` に集約する。
- generator helper から完全な DMMF を生成し、バックアップの表・列・主キー・自己参照の検証に使う。生成物は build 時に作り、コミットしない。
- `DATABASE_URL` は Prisma Config から Prisma CLI に渡す。環境変数がない状態でも `prisma generate` を実行できるようにし、DB に接続するコマンドでは既存の DB 名ガードを維持する。
- すべてのクライアント生成を PostgreSQL adapter 経由にし、明示的に渡す URL も含めて `niho_finance` の DB 名を検証する。1 プロセスあたり pool は最大 3 接続、接続待ちは 10 秒、idle timeout は 300 秒とし、Cloud Run 1 vCPU での Prisma 6 の pool 上限と既存の待ち時間に合わせる。
- `fast-xml-parser` は既存の `^5.3.4` の範囲で `5.12.1` 以上へ更新する。
- DB schema、migration、勘定・仕訳ルール、保存済みデータは変更しない。

## 理由

Prisma 7.10.1 は Prisma 6 のサポート終了後も更新を受けられる。付随する依存のうち修正版へ更新されない `effect` と `cross-spawn` は親依存に限定した scoped override で補う。migrate イメージから開発専用依存を除くため、CI の production audit が配備対象の依存セットを確認できる。新しい generator と一つの import facade により、将来の generator 変更が DB package 内に収まる。完全な DMMF を別途生成することで、バックアップのスキーマ検査と復元動作を守る。

`fast-xml-parser` は現在の互換範囲にある修正版を使うため、アプリコードの変更を伴わない。

## 影響

- Node.js の最小対応版を `22.12` にする（Prisma 7.10.1 の要件）。
- Prisma CLI の設定、Docker build、seed・reset・migration コマンドを Prisma 7 の仕様に合わせる。
- Prisma adapter への移行後も、既存の DB テスト・バックアップ復元・仕訳不変条件を CI で検証する。
- 既存 migration と本番 DB のデータは変更しない。配備前に migration diff が空であることを確認する。

## 参考

- [Prisma ORM 7 upgrade guide](https://www.prisma.io/docs/guides/upgrade-prisma-orm/v7)
- [Prisma ORM 7 connection pool settings](https://www.prisma.io/docs/orm/v7/prisma-client/setup-and-configuration/databases-connections/connection-pool)
- [deepmerge-ts advisory](https://github.com/advisories/GHSA-ggr8-5vv4-36mx)
- [effect advisory](https://github.com/advisories/GHSA-7589-6fvf-x4pw)
- [fast-xml-parser advisory](https://github.com/advisories/GHSA-7cfw-w2rf-f3jc)
- [cross-spawn advisory 1](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)
- [cross-spawn advisory 2](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)
- [cross-spawn advisory 3](https://github.com/advisories/GHSA-w3gc-668g-rf8f)
- [Prisma runtime DMMF metadata issue](https://github.com/prisma/orm/issues/28348)
