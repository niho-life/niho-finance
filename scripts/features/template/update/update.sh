#!/bin/bash
set -Eeuo pipefail
umask 077

fail() {
  printf '%s\n' "$1" >&3
  exit 1
}

isolated() {
  docker run --rm --pull=never --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --memory=192m --pids-limit=64 --mount "type=bind,src=$root/tools,dst=/tools,readonly" "$@"
}

fetch_file() {
  isolated "$node" node /tools/fetch.mjs "$1"
}

verify() {
  local input=$stage
  if [[ $1 == active ]]; then input=$root/releases; fi
  isolated --network=none --mount "type=bind,src=$root/state,dst=/state,readonly" \
    --mount "type=bind,src=$input,dst=/input,readonly" "$node" node /tools/verify.mjs "$@"
}

state() {
  local mode=,readonly
  local -a input=()
  if [[ $1 != read ]]; then mode=; fi
  # Attaching stdin elsewhere would swallow the answers the administrator is about to type.
  if [[ $1 == seen ]]; then input=(-i); fi
  isolated --network=none --mount "type=bind,src=$root/state,dst=/state$mode" \
    ${input[@]+"${input[@]}"} "$node" node /tools/state.mjs /state "$@"
}

publish() {
  local owner
  owner=$(stat -c %u:%g "$company") || return 1
  [[ $owner != 0:* ]] || return 1
  isolated --network=none --user "$owner" \
    --mount type=volume,src=niho-office_documents,dst=/storage,volume-nocopy \
    "$node" node /tools/state.mjs /storage/status publish "$@"
}

finish() {
  local result=$? status current checked applied
  trap - EXIT ERR
  rm -rf -- "$stage"
  status=$(state read) || exit 1
  read -r _ _ current _ _ _ checked applied <<< "$status"
  if [[ $result == 0 ]]; then issue=$notice; fi
  # One night without a connection keeps the last result. The screen warns after three days.
  if [[ $current != - && -n $issue ]]; then
    publish "$current" "$checked" "$applied" "$unapplied" "$issue" || fail "更新結果を保存できません。保存先を確認してください。"
  fi
  exit "$result"
}

compose() {
  local config=$root/releases/$1
  shift
  env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin NIHO_CONFIG="$config" docker compose --project-name niho-office --project-directory "$company" \
    --env-file "$company/.env" -f "$config/compose.yaml" "$@"
}

space() {
  local dir
  dir=$(docker info --format '{{.DockerRootDir}}')
  df -Pk "$dir" "$company" "$root" | awk -v need="$1" 'NR>1 {if ($4<need*1048576) exit 1} END {if(NR<2) exit 1}'
}

running() {
  local ver=$1 id image actual expected service ids services hashes label
  services=$(compose "$ver" config --services) || return 1
  if [[ ${2:-} == yes ]]; then hashes=$(compose "$ver" config --hash '*') || return 1; fi
  ids=$(compose "$ver" ps -q) || return 1
  [[ -n $ids ]] || return 1
  local active=" "
  for id in $ids; do
    read -r service image actual label < <(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}} {{.Image}} {{index .Config.Labels "com.docker.compose.config-hash"}}' "$id")
    [[ $service =~ ^[a-z]+$ && $image =~ @sha256:[a-f0-9]{64}$ ]] || return 1
    if [[ ${2:-} == yes ]]; then
      [[ $label =~ ^[a-f0-9]{64}$ ]] && grep -qxF "$service $label" <<< "$hashes" || return 1
    fi
    expected=$(awk -v service="$service" '
      {value=$2; gsub(/"/,"",value)}
      /^[a-z]/ {section=$1}
      section=="x-runtime:" && /^  image: / {runtime=value}
      section=="services:" && /^  [a-z-]+:/ {name=substr($1,1,length($1)-1)}
      section=="services:" && /^    image: / {images[name]=value}
      END {print images[service] ? images[service] : runtime}
    ' "$root/releases/$ver/compose.yaml") || return 1
    [[ $image == "$expected" && $active != *" $service "* ]] || return 1
    active+=" $service "
    expected=$(docker image inspect --format '{{.Id}}' "$image") || return 1
    [[ $actual == "$expected" ]] || return 1
  done
  for service in $services; do
    case $service in
      app|own|api|backup|offsite|proxy|cloudflared|db) [[ $active == *" $service "* ]] || return 1 ;;
    esac
  done
}

images() {
  compose "$1" --profile tools --profile api --profile cloudflare --profile offsite config --images
}

pull() {
  local ref refs
  refs=$(images "$1") || return 1
  while read -r ref; do
    [[ $ref =~ @sha256:[a-f0-9]{64}$ ]] || return 1
    docker pull --platform "linux/$arch" "$ref" >/dev/null || return 1
  done <<< "$refs"
}

prune() {
  local ver refs dir ref keep=''
  for ver in "$@"; do
    refs=$(images "$ver") || return 1
    keep+=$refs$'\n'
  done
  for dir in "$root"/releases/*; do
    ver=${dir##*/}
    if [[ " $* " == *" $ver "* ]]; then continue; fi
    refs=$(images "$ver") || refs=''
    while read -r ref; do
      if [[ -n $ref ]] && ! grep -qxF "$ref" <<< "$keep"; then docker image rm "$ref" >/dev/null || :; fi
    done <<< "$refs"
    rm -rf -- "$dir"
  done
}

snapshot() {
  local line
  line=$(compose "$1" run --no-deps --rm -T -e NIHO_UPDATE_LOCK=held \
    --entrypoint bash backup /releases/current/backup.sh snapshot </dev/null) || return 1
  [[ $line =~ ([0-9]{8}-[0-9]{6}-before-[0-9]+\.dump)$ ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}

switch() {
  local ver=$1 action=$2 services service
  services=$(compose "$ver" config --services)
  compose "$ver" run --rm --no-deps -T prepare </dev/null >/dev/null
  compose "$ver" up -d --no-deps --pull never --no-build --wait --wait-timeout 120 db
  compose "$ver" run --no-deps --rm -T -e NIHO_UPDATE_LOCK=held --entrypoint bash migrate /backup.sh "$action" </dev/null >/dev/null
  local -a start=()
  for service in $services; do
    case $service in
      app|own|api|offsite|proxy|cloudflared) start+=("$service") ;;
    esac
  done
  compose "$ver" up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 180 "${start[@]}"
  # Daily backup waits on the lock held by this process.
  compose "$ver" up -d --no-deps --no-build --pull never backup
}

healthy() {
  local ver=$1
  compose "$ver" exec -T app node /releases/current/jobs.mjs health </dev/null >/dev/null
  running "$ver"
}

recover() {
  local old=$1 migration=$2 backup=$3 answer
  verify active
  if [[ $migration == yes ]]; then
    if [[ $auto == yes ]]; then
      issue=interrupted
      fail "移行を含む更新が途中です。niho-office update で復旧方法を選んでください。"
    fi
    printf '移行前の控え %s から DB と証憑を戻しますか？ 復元する場合は「復元」、続ける場合は「維持」と入力してください。\n' "$backup" >&3
    read -r answer
    case $answer in
      復元)
        compose "$old" stop
        compose "$old" up -d --no-deps --pull never --no-build --wait --wait-timeout 120 db
        compose "$old" run --rm -T --no-deps -e NIHO_UPDATE_LOCK=held restore "$backup" </dev/null >/dev/null ;;
      維持) ;;
      *) fail "復旧の選択が必要です。niho-office update を再実行してください。" ;;
    esac
  fi
  switch "$old" rollback
  healthy "$old"
  state abort
  issue=rollback
}

checkpoint() { :; }

setup_company() {
  local config=$root/releases/$1 owner
  local -a tty=()
  if [[ -t 0 ]]; then tty=(-t); fi
  owner=$(stat -c %u:%g "$company")
  mkdir "$stage/setup"
  chown "$owner" "$stage/setup"
  # setup records its own user as the user of every service.
  isolated --network=none --user "$owner" -i ${tty[@]+"${tty[@]}"} --workdir /project \
    --mount "type=bind,src=$config,dst=/config,readonly" \
    --mount "type=bind,src=$stage/setup,dst=/project" \
    "$node" node /config/setup.mjs 2>&3
  [[ ! -e $company/.env && ! -L $company/.env ]]
  install -m 600 -o "${owner%:*}" -g "${owner#*:}" "$stage/setup/.env" "$company/.env"
}

reason() {
  issue=failed
  case $(cat "$stage/error") in
    expired) issue=expired; fail "最新か確かめられません。新しい一覧の公開を確認してください。" ;;
    clock|date) fail "時刻が合いません。時刻合わせを確認してください。" ;;
    rollback|equivocation) fail "一覧の番号と内容が一致しません。配布元の一覧を確認してください。" ;;
    signature|key) fail "署名を確認できません。根の公開鍵を確認してください。" ;;
    feature) fail "機能の組が違います。対象の版を確認してください。" ;;
    version) fail "この版からは更新できません。更新元の版を確認してください。" ;;
    interface) fail "つなぎ口の番号が違います。対応する版を確認してください。" ;;
    hash|tar|image) fail "設定一式が一致しません。配布元のハッシュを確認してください。" ;;
    state) fail "更新記録を読めません。管理者に記録の復旧を依頼してください。" ;;
    *) fail "一覧の形式が違います。配布元の一覧を確認してください。" ;;
  esac
}

update() {
  local requested='' check=no file status _set arch current pending migration backup target hash entry need
  auto=no
  if [[ ${1:-} == --auto ]]; then
    [[ $# == 1 ]] || fail "自動更新は niho-office update --auto で実行してください。"
    auto=yes
    shift
  fi
  if [[ ${1:-} == --check ]]; then check=yes; shift; fi
  [[ $# -le 1 ]] || fail "引数が多すぎます。niho-office update [版] を使ってください。"
  requested=${1:-}
  [[ -z $requested || $requested =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "版の形が違います。X.Y.Z で指定してください。"
  rm -rf -- "$root"/.stage.*
  stage=$(mktemp -d "$root/.stage.XXXXXXXX")
  issue=''
  unapplied=-
  notice=-
  trap finish EXIT
  status=$(state read) || fail "更新記録を読めません。管理者に記録の復旧を依頼してください。"
  read -r _set arch current pending migration backup _ _ <<< "$status"
  if [[ $pending != - ]]; then
    unapplied=$pending
    issue=interrupted
    [[ $check == no ]] || fail "更新が途中です。niho-office update を実行してください。"
    recover "$current" "$migration" "$backup"
    fail "前の版に戻しました。更新の原因を確認してください。"
  fi
  for file in keys.json keys.sig; do
    fetch_file "$file" > "$stage/$file" || fail "鍵の一覧を取れません。GitHub への接続を確認してください。"
  done
  verify keys > "$stage/seen" 2>"$stage/error" || reason
  state seen < "$stage/seen"
  for file in releases.json releases.sig; do
    fetch_file "$file" > "$stage/$file" || fail "一覧を取れません。GitHub への接続を確認してください。"
  done
  verify catalog > "$stage/seen" 2>"$stage/error" || reason
  state seen catalog < "$stage/seen"
  if [[ $auto == yes ]]; then requested=--auto; fi
  verify select "$requested" > "$stage/plan" 2>"$stage/error" || reason
  {
    read -r target hash entry
    read -r unapplied notice
  } < "$stage/plan"
  issue=failed
  if [[ $auto == yes && $target != - && $unapplied == - ]]; then unapplied=$target; fi
  checkpoint verified
  if [[ $current != - ]]; then
    [[ -f $company/.env ]] || fail "会社の設定がありません。.env を控えから戻してください。"
    verify active 2>"$stage/error" || reason
    if ! running "$current" "$auto"; then
      issue=configuration
      fail "動いている物が導入した版と違います。niho-office compose up -d を実行してから、やり直してください。"
    fi
  fi
  if [[ $target == - ]]; then printf '確認済み %s\n' "$current"; return; fi
  need=4
  if [[ $current == - ]]; then need=8; fi
  space "$need" || fail "空き容量が足りません。$need GB 以上を確保してください。"
  checkpoint checked
  if [[ $target == "$current" ]]; then printf '確認済み %s\n' "$target"; return; fi
  fetch_file "$hash.tar" > "$stage/config.tar" || fail "設定を取れません。GitHub への接続を確認してください。"
  verify staged "$entry" > "$stage/verified.tar" 2>"$stage/error" || reason
  if [[ $check == yes ]]; then printf '更新可能 %s\n' "$target"; return; fi
  mkdir "$stage/config"
  tar -xf "$stage/verified.tar" -C "$stage/config" --no-same-owner --no-same-permissions -- compose.yaml Caddyfile setup.mjs backup.sh jobs.mjs
  mv "$stage/verified.tar" "$stage/config/config.tar"
  chmod 755 "$stage/config"
  chmod 644 "$stage/config/"*
  rm -rf -- "$root/releases/$target"
  mv "$stage/config" "$root/releases/$target"
  sync -f "$root/releases"
  if [[ ! -e $company/.env ]]; then setup_company "$target"; fi
  pull "$target" || fail "イメージを取れません。配布元への接続を確認してください。"
  checkpoint pulled
  if [[ $current == - ]]; then
    switch "$target" migrate
    healthy "$target"
    state commit "$entry"
  else
    backup=$(snapshot "$current") || fail "控えを取れません。控えの保存先を確認してください。"
    checkpoint backed-up
    state begin "$entry" "$backup"
    checkpoint recorded
    trap 'rollback "$current"' ERR
    switch "$target" migrate
    checkpoint switched
    healthy "$target"
    checkpoint healthy
    state commit
    trap - ERR
  fi
  checkpoint committed
  prune "$target" "${current/#-/$target}" || :
  printf '更新完了 %s\n' "$target"
}

rollback() {
  trap 'fail "復旧が途中です。niho-office update を再実行してください。"' ERR
  local status pending migration backup
  status=$(state read)
  read -r _ _ _ pending migration backup _ _ <<< "$status"
  if [[ $pending != - ]]; then
    recover "$1" "$migration" "$backup"
    fail "更新に失敗し、前の版に戻しました。更新の原因を確認してください。"
  fi
  fail "更新の記録を確認してください。"
}

lock() {
  exec 9<"$company/backups/.lock"
  if [[ ${1:-} == update && ${2:-} == --auto ]]; then
    flock -w 1800 9 || fail "控えか更新が進行中です。次の夜に確認します。"
  else
    flock -n 9 || fail "控えか更新が進行中です。終わってから再実行してください。"
  fi
}

main() {
  [[ $EUID == 0 ]] || fail "管理者の権限が要ります。sudo で実行してください。"
  root=/opt/niho-office
  read -r company < "$root/company"
  read -r node < "$root/node"
  [[ $company == /* && $node =~ ^ghcr.io/niho-life/niho-office-node@sha256:[a-f0-9]{64}$ ]] || fail "導入記録が違います。管理者に復旧を依頼してください。"
  local dir
  for dir in backups apps/web/own own-dist certs .caddy backups/.lock; do
    [[ -e $company/$dir && ! -L $company/$dir ]] || fail "会社の設定が違います。会社のフォルダを確認してください。"
  done
  [[ ! -L $company/.env && -f $company/backups/.lock ]] || fail "会社の設定が違います。.env と控えの場所を確認してください。"
  lock "$@"
  case ${1:-} in
    update) shift; update "$@" ;;
    compose)
      shift
      local status current pending
      status=$(state read)
      read -r _ _ current pending _ _ <<< "$status"
      [[ $current != - && $pending == - ]] || fail "導入か更新が途中です。niho-office update を実行してください。"
      stage=$root
      verify active || fail "設定一式が導入した版と違います。管理者に復旧を依頼してください。"
      # backup.sh takes this lock itself in migrate and restore.
      exec 9<&-
      trap - ERR
      compose "$current" "$@" 2>&3 ;;
    *) fail "使い方を確認してください。niho-office update [版] か niho-office compose <docker compose の引数> を使ってください。" ;;
  esac
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
  unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG
  exec 3>&2 2>/dev/null
  trap 'fail "更新を続けられません。niho-office update を再実行してください。"' ERR
  main "$@"
fi
