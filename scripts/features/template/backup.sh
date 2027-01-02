#!/bin/bash
set -euo pipefail
umask 077
export TZ=Asia/Tokyo
export PGOPTIONS="-c timezone=Asia/Tokyo"
if [[ "$1" == migrate ]]; then
  source=/source/own
  if [[ ! -e "$source" && ! -L "$source" ]]; then source=/empty-own; fi
  if [[ -L "$source" ]] || ! diff -qr --no-dereference -X /own-ignore "$source" /app/apps/web/own >/dev/null; then
    echo '会社専用の部分がイメージと異なります。docker compose up -d --build で作り直してください' >&2
    exit 1
  fi
fi
cd /backups
exec 9>.lock

sql() {
  psql -X -qAt -v ON_ERROR_STOP=1 -c "$1"
}

dump() {
  name="$(date +%Y%m%d-%H%M%S)-$1-$(date +%N).dump"
  pg_dump -Fc -f "$name.tmp"
  mkdir -p /storage/documents /storage/library
  tar -C /storage -cf "$name.files.tmp" documents library
  mv "$name.files.tmp" "$name.files"
  mv "$name.tmp" "$name"
  mkdir -p /storage/status
  printf '{"lastAt":"%s","lastName":"%s"}\n' "$(date -u +%FT%TZ)" "$name" > /storage/status/local.json.tmp
  mv /storage/status/local.json.tmp /storage/status/local.json
  echo "控え $name"
}

daily() {
  local release
  release=$(readlink /releases/current)
  trap 'exit 0' TERM
  while :; do
    flock 9
    today=$(date +%Y%m%d)
    if ! compgen -G "$today-*-daily-*.dump" >/dev/null; then
      dump daily
    fi
    find . -maxdepth 1 -name '*.dump*' -type f -mtime +13 -delete
    touch /tmp/backup-ok
    flock -u 9
    now=$(date +%s)
    next=$(date -d 'today 03:00' +%s)
    if (( next <= now )); then next=$((next + 86400)); fi
    while (( $(date +%s) < next )); do
      sleep 60 &
      wait $!
      # The container restarts and runs the script of the new version.
      if [[ $(readlink /releases/current) != "$release" ]]; then exit 0; fi
    done
  done
}

pending() {
  local files applied
  files=$(find /app/packages/db/prisma/migrations -name migration.sql -printf '%h\n' | sed 's|.*/||' | sort)
  local table
  table=$(sql "SELECT to_regclass('public._prisma_migrations')") || return 2
  if [[ -z "$table" ]]; then return 0; fi
  applied=$(sql "SELECT migration_name FROM public._prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name") || return 2
  if [[ "$files" != "$applied" ]]; then return 0; fi
  if [[ ! -f /app/apps/web/own/finance.json ]]; then return 1; fi
  table=$(sql "SELECT to_regclass('own.own_migration')") || return 2
  if [[ -z "$table" ]]; then return 0; fi
  files=$(find /app/apps/web/own -path '*/migrations/*.sql' -printf '%f\n' | sort)
  applied=$(sql "SELECT name FROM own.own_migration ORDER BY number") || return 2
  [[ "$files" != "$applied" ]]
}

migrate() {
  local name="なし" reason="移行の確認" release
  log=$(mktemp)
  trap 'rm -f "$log"' EXIT
  trap 'echo "移行失敗 控え $name 理由 $reason" >&2' ERR
  flock 9
  if pending; then
    reason="控えの作成"
    dump before
  else
    [[ $? == 1 ]]
  fi
  reason="本体の移行・権限・会社専用の移行"
  if ! bash /app/scripts/db/migrate.sh >"$log" 2>&1; then
    if grep -q 'own:' "$log"; then reason="会社専用の移行"; fi
    code=$(grep -oE 'P[0-9]{4}' "$log" | head -1 || :)
    if [[ -n "$code" ]]; then reason="$reason ($code)"; fi
    echo "移行失敗 控え $name 理由 $reason" >&2
    exit 1
  fi
  reason="実行ファイルの切り替え"
  release=$(sha256sum /runtime.tar /app/packages/db/prisma/migrations/*/migration.sql | sha256sum | cut -d' ' -f1)
  cd /releases
  if [[ ! -d "$release" ]]; then
    rm -rf -- "$release.tmp"
    mkdir "$release.tmp"
    tar -xf /runtime.tar -C "$release.tmp"
    mv "$release.tmp" "$release"
  fi
  previous=$(readlink current || :)
  ln -sfn "$release" next
  mv -Tf next current
  # -type d leaves the `current` link alone: following it would empty the running release.
  find . -mindepth 1 -maxdepth 1 -type d ! -name "$release" ! -name "$previous" -exec rm -rf {} +
  rm -f "$log"
  trap - EXIT
  echo "移行完了 $release"
}

restore() {
  local file=$1
  [[ "$file" =~ ^[0-9]{8}-[0-9]{6}-(daily|before)-[0-9]+\.dump$ && -f "$file" ]] || {
    echo "backups にある控えの名前を確認してください" >&2
    exit 1
  }
  flock 9
  export PGDATABASE=postgres
  createdb niho_finance_restore
  trap 'dropdb --if-exists niho_finance_restore' EXIT
  pg_restore --exit-on-error -d niho_finance_restore "$file"
  PGDATABASE=niho_finance_restore sql "UPDATE sign_in_session SET ended_at=now() WHERE ended_at IS NULL"
  if [[ $(sql "SELECT 1 FROM pg_roles WHERE rolname='niho_finance_own'") == 1 ]]; then
    sql "ALTER ROLE niho_finance_own IN DATABASE niho_finance_restore SET search_path=own; ALTER ROLE niho_finance_own IN DATABASE niho_finance_restore SET statement_timeout='5s'"
  fi
  rm -rf /storage/restore
  mkdir -p /storage/restore /storage/documents
  tar -xf "$file.files" -C /storage/restore
  test -d /storage/restore/documents
  sql "ALTER DATABASE niho_finance ALLOW_CONNECTIONS false"
  trap 'sql "ALTER DATABASE niho_finance ALLOW_CONNECTIONS true"; dropdb --if-exists niho_finance_restore' EXIT
  sql "SELECT pg_terminate_backend(pid,5000) FROM pg_stat_activity WHERE datname='niho_finance'" >/dev/null
  sql "BEGIN; ALTER DATABASE niho_finance RENAME TO niho_finance_old; ALTER DATABASE niho_finance_restore RENAME TO niho_finance; COMMIT"
  mv /storage/documents /storage/restore/previous
  mv /storage/restore/documents /storage/documents
  mkdir -p /storage/library /storage/restore/library
  mv /storage/library /storage/restore/previous-library
  mv /storage/restore/library /storage/library
  rm -rf /storage/restore
  trap - EXIT
  dropdb niho_finance_old
  echo "復元完了 $file"
}

case "$1" in
  daily) daily ;;
  snapshot) flock 9; dump before ;;
  migrate) migrate ;;
  restore) restore "${2:-}" ;;
  *) exit 1 ;;
esac
