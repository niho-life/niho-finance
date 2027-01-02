#!/bin/bash
set -euo pipefail
umask 077
export TZ=Asia/Tokyo
export PGOPTIONS="-c timezone=Asia/Tokyo"
cd /backups
exec 9>.lock

lock() {
  if [[ ${NIHO_UPDATE_LOCK:-} == held ]]; then
    # The host holds .lock across the whole switch, including these one-shot containers.
    if flock -n 9; then exit 1; fi
  else
    flock 9
  fi
  exec 8>.operation
  flock 8
}

sql() {
  psql -X -qAt -v ON_ERROR_STOP=1 -c "$1"
}

dump() {
  name="$(date +%Y%m%d-%H%M%S)-$1-$(date +%N).dump"
  pg_dump -Fc -f "$name.tmp"
  mkdir -p /storage/documents
  tar -C /storage -cf "$name.files.tmp" documents
  mv "$name.files.tmp" "$name.files"
  mv "$name.tmp" "$name"
  sync "$name" "$name.files" .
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
    local latest=''
    for file in ????????-??????-before-*.dump; do
      if [[ -f $file && ( -z $latest || $file -nt $latest ) ]]; then latest=$file; fi
    done
    find . -maxdepth 1 -name '*.dump*' -type f -mtime +13 ! -name "$latest" ! -name "$latest.files" -delete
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
  local manifest
  applied=$(sql "SELECT hash FROM public.own_release WHERE active") || return 2
  for manifest in /own-dist/current/manifest.json /own/current/manifest.json; do
    if [[ ! -f "$manifest" || -L "$manifest" ]]; then continue; fi
    if [[ "$manifest" == /own-dist/* && -L /own-dist/current ]]; then continue; fi
    if [[ $(stat -c %s "$manifest") -gt 1048576 ]]; then continue; fi
    files=$(sha256sum "$manifest" | cut -d' ' -f1)
    if [[ "$files" != "$applied" ]]; then return 0; fi
  done
  return 1
}

migrate() {
  local name="なし" reason="移行の確認" release
  log=$(mktemp)
  trap 'rm -f "$log"' EXIT
  trap 'echo "移行失敗 控え $name 理由 $reason" >&2' ERR
  lock
  if [[ ${NIHO_UPDATE_LOCK:-} == held ]]; then
    name=保存済み
  elif pending; then
    reason="控えの作成"
    dump before
  else
    [[ $? == 1 ]]
  fi
  reason="本体の移行・権限"
  if [[ ${1:-} != rollback ]] && ! bash /app/scripts/db/migrate.sh /app --core-only >"$log" 2>&1; then
    code=$(grep -oE 'P[0-9]{4}' "$log" | head -1 || :)
    if [[ -n "$code" ]]; then reason="$reason ($code)"; fi
    echo "移行失敗 控え $name 理由 $reason" >&2
    exit 1
  fi
  reason="会社専用の部分の切り替え"
  cd /app
  local -a publish=()
  if [[ ${NIHO_UPDATE_LOCK:-} == held ]]; then publish=(keep); fi
  node --import tsx /app/packages/db/scripts/own-publish.mjs "${publish[@]}"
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
  [[ "$file" =~ ^[0-9]{8}-[0-9]{6}-(daily|before)-[0-9]+\.dump$ && -f "$file" && -f "$file.files" ]] || {
    echo "backups にある控えの名前を確認してください" >&2
    exit 1
  }
  lock
  export PGDATABASE=postgres
  dropdb --if-exists --force niho_finance_restore
  dropdb --if-exists --force niho_finance_old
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
  rm -rf /storage/restore
  trap - EXIT
  dropdb niho_finance_old
  echo "復元完了 $file"
}

case "$1" in
  daily) daily ;;
  snapshot) lock; dump before ;;
  migrate) migrate ;;
  rollback) [[ ${NIHO_UPDATE_LOCK:-} == held ]] && migrate rollback ;;
  restore) restore "${2:-}" ;;
  *) exit 1 ;;
esac
