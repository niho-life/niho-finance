#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?Set DATABASE_URL to a disposable, empty database}"
previous=$(git rev-parse --verify "${1:?Specify the previous commit}^{commit}")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/old" "$work/current"
git archive "$previous" | tar -x -C "$work/old"
# Use this checkout's files, including new migrations, without copying local configuration.
git ls-files -z --cached --others --exclude-standard -- package.json package-lock.json tsconfig.base.json apps packages scripts \
  ':!**/.env*' ':!apps/web/own/**' | tar -cf - --null -T - | tar -xf - -C "$work/current"

unset OWN_DATABASE_URL OWN_DIR NIHO_FINANCE_DATABASE_NAME
export CHECKPOINT_DISABLE=1 npm_config_update_notifier=false
NIHO_FINANCE_APP_DATABASE_URL=$(node -e '
  const url = new URL(process.env.DATABASE_URL);
  url.username = "niho_finance_app";
  url.password = "fixturePassword";
  console.log(url.href);
')
export NIHO_FINANCE_APP_DATABASE_URL
cd "$work/current"
npm ci
query() {
  node --import tsx --input-type=module - "$1" <<'JS'
import { Client } from "pg";
import { assertNihoFinanceDatabase } from "./packages/db/src/env.ts";
const connectionString = process.env.DATABASE_URL;
assertNihoFinanceDatabase(connectionString);
const client = new Client({ connectionString });
await client.connect();
try {
  const { rows } = await client.query(process.argv[2]);
  console.log(JSON.stringify(rows));
} finally {
  await client.end();
}
JS
}

[[ $(query "SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace LIMIT 1") == '[]' ]] ||
  { echo "Expected an empty database" >&2; exit 1; }

snapshot() {
  query "SELECT
    (SELECT count(*) FROM journal_entry) AS entries,
    sum(amount) FILTER (WHERE side = 'debit') AS debit,
    sum(amount) FILTER (WHERE side = 'credit') AS credit,
    (SELECT count(*) FROM app_user) AS users,
    (SELECT count(*) FROM employee) AS employees,
    (SELECT count(*) FROM invoice) AS invoices
    FROM journal_line"
}

(
  cd "$work/old"
  npm ci
  npm run db:migrate
  npm run db:seed
)
snapshot > "$work/before"
# A migration may record its own changes: the audit log can grow, but earlier rows stay the same.
now=$(query "SELECT now() AS at" | node -pe 'JSON.parse(require("node:fs").readFileSync(0, "utf8"))[0].at')
audit="SELECT count(*) AS rows, md5(string_agg(
  (id, at, actor, action, entity, entity_id, before, after, reason)::text, '' ORDER BY id)) AS digest
  FROM audit_log WHERE at <= '$now'"
query "$audit" > "$work/audit-before"
bash scripts/db/migrate.sh "$PWD"
npm run db:check-schema
query "SELECT migration_name FROM _prisma_migrations
       WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name" > "$work/applied"
node --input-type=module - "$work/applied" <<'JS'
import { deepStrictEqual } from "node:assert";
import { readFileSync, readdirSync, existsSync } from "node:fs";
const folder = "packages/db/prisma/migrations";
const expected = readdirSync(folder).filter(name => existsSync(folder + "/" + name + "/migration.sql")).sort();
const applied = JSON.parse(readFileSync(process.argv[2], "utf8"));
deepStrictEqual(applied.map(row => row.migration_name), expected);
JS
snapshot > "$work/after"
diff -u "$work/before" "$work/after"
query "$audit" > "$work/audit-after"
diff -u "$work/audit-before" "$work/audit-after"
echo "Upgrade verified from $previous"
