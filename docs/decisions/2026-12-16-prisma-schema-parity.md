# Prisma スキーマと適用済み migration の整合

- 関連 #365、#366
- 適用済み migration の外部キーと列の既定値を Prisma スキーマにも明示する。領収書から請求書への参照は制限を維持する。
- 空のDBに migration を適用した後、Prisma が比較できる定義を突き合わせる。トリガーや CHECK 制約は既存の DB テストで検証する。
