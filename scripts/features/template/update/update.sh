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
  isolated --network=none --user "$owner" \
    --mount type=volume,src=niho-office_documents,dst=/storage,volume-nocopy \
    "$node" node /tools/state.mjs /storage/status publish "$@"
}

finish() {
  local result=$? status current pending checked applied
  trap - EXIT ERR
  rm -rf -- "$stage"
  status=$(state read) || exit 1
  read -r _ _ current pending _ _ checked applied _ _ <<< "$status"
  if [[ $result == 0 ]]; then
    issue=$notice
    unapplied=$offered
  fi
  if [[ $pending != - ]]; then
    issue=interrupted
    unapplied=$pending
  fi
  # One night without a connection keeps the last result. The screen warns after three days.
  if [[ $current != - && -n $issue ]]; then
    publish "$current" "$checked" "$applied" "$unapplied" "$issue" || fail "更新結果を保存できません。保存先を確認してください。"
  fi
  exit "$result"
}

compose() {
  local config=$root/releases/$1
  shift
  env -i PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin NIHO_CONFIG="$config" \
    FINANCE_UID="${owner%:*}" FINANCE_GID="${owner#*:}" \
    docker compose --project-name niho-office --project-directory "$company" \
    --env-file "$env_file" -f "$config/compose.yaml" "$@"
}

space() {
  local dir
  dir=$(docker info --format '{{.DockerRootDir}}')
  df -Pk "$dir" "$company" "$root" | awk -v need="$1" 'NR>1 {if ($4<need*1048576) exit 1} END {if(NR<2) exit 1}'
}

running() {
  local ver=$1 id image actual expected service ids services hashes label
  services=$(compose "$ver" config --services) || return 1
  hashes=$(compose "$ver" config --hash '*') || return 1
  ids=$(compose "$ver" ps -q) || return 1
  [[ -n $ids ]] || return 1
  local active=" "
  for id in $ids; do
    read -r service image actual label < <(docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}} {{.Image}} {{index .Config.Labels "com.docker.compose.config-hash"}}' "$id")
    [[ $service =~ ^[a-z]+$ && $image =~ @sha256:[a-f0-9]{64}$ ]] || return 1
    [[ $label =~ ^[a-f0-9]{64}$ && $active != *" $service "* ]] || return 1
    grep -qxF "$service $label" <<< "$hashes" || return 1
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
  local ver refs dir ref removed installed keep=''
  for ver in "$@"; do
    if [[ $ver == - ]]; then continue; fi
    refs=$(images "$ver") || return 1
    keep+=$refs$'\n'
  done
  for dir in "$root"/releases/*; do
    ver=${dir##*/}
    if [[ " $* " == *" $ver "* ]]; then continue; fi
    refs=$(images "$ver") || continue
    installed=$(docker image ls --digests --format '{{.Repository}}@{{.Digest}}') || return 1
    removed=yes
    while read -r ref; do
      if grep -qxF "$ref" <<< "$installed" && ! grep -qxF "$ref" <<< "$keep"; then
        docker image rm "$ref" >/dev/null || removed=no
      fi
    done <<< "$refs"
    if [[ $removed == yes ]]; then rm -rf -- "$dir"; fi
  done
  return 0
}

snapshot() {
  local line
  line=$(compose "$1" run --no-deps --rm -T -e NIHO_UPDATE_LOCK=held \
    --entrypoint bash backup /releases/current/backup.sh snapshot </dev/null) || return 1
  [[ $line =~ ([0-9]{8}-[0-9]{6}-before-[0-9]+\.dump)$ ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}"
}

stop_writers() {
  local services service
  local -a stop=()
  services=$(compose "$1" config --services)
  for service in $services; do
    case $service in
      proxy|cloudflared|app|api|offsite) stop+=("$service") ;;
    esac
  done
  compose "$1" stop "${stop[@]}"
}

switch() {
  local ver=$1 action=$2 services service
  local -a start=() entrance=()
  services=$(compose "$ver" config --services)
  for service in $services; do
    case $service in
      app|own|api|offsite) start+=("$service") ;;
      proxy|cloudflared) entrance+=("$service") ;;
    esac
  done
  compose "$ver" run --rm --no-deps -T prepare </dev/null >/dev/null
  compose "$ver" up -d --no-deps --pull never --no-build --wait --wait-timeout 120 db
  compose "$ver" run --no-deps --rm -T -e NIHO_UPDATE_LOCK=held --entrypoint bash migrate /backup.sh "$action" </dev/null >/dev/null
  compose "$ver" up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 180 "${start[@]}"
  compose "$ver" exec -T app node /releases/current/jobs.mjs health </dev/null >/dev/null
  compose "$ver" up -d --no-deps --no-build --pull never --force-recreate --wait --wait-timeout 180 "${entrance[@]}"
  # Daily backup waits on the lock held by this process.
  compose "$ver" up -d --no-deps --no-build --pull never backup
}

recover() {
  local old=$1 migration=$2 backup=$3 restoring=$4 answer=復元
  verify active
  if [[ $migration == yes && $backup != - ]]; then
    if [[ $auto == yes ]]; then
      issue=interrupted
      fail "移行を含む更新が途中です。niho-office update で復旧方法を選んでください。"
    fi
    if [[ $restoring == no ]]; then
      printf '移行前の控え %s から DB と証憑を戻しますか？ 復元する場合は「復元」、続ける場合は「維持」と入力してください。\n' "$backup" >&3
      read -r answer <&4
    fi
    case $answer in
      復元)
        state restoring
        checkpoint restoring
        compose "$old" stop
        compose "$old" up -d --no-deps --pull never --no-build --wait --wait-timeout 120 db
        compose "$old" run --rm -T --no-deps -e NIHO_UPDATE_LOCK=held restore "$backup" </dev/null >/dev/null ;;
      維持) ;;
      *) fail "復旧の選択が必要です。niho-office update を再実行してください。" ;;
    esac
  fi
  switch "$old" rollback
  running "$old"
  state abort
  issue=rollback
}

checkpoint() { :; }

setup_company() {
  local config=$root/releases/$1
  local -a tty=()
  if [[ -t 0 ]]; then tty=(-t); fi
  mkdir "$stage/setup"
  chown "$owner" "$stage/setup"
  # setup records its own user as the user of every service.
  isolated --network=none --user "$owner" -i ${tty[@]+"${tty[@]}"} --workdir /project \
    --mount "type=bind,src=$config,dst=/config,readonly" \
    --mount "type=bind,src=$stage/setup,dst=/project" \
    "$node" node /config/setup.mjs 2>&3
  [[ ! -e $company/.env && ! -L $company/.env ]]
  install -m 600 -o "${owner%:*}" -g "${owner#*:}" "$stage/setup/.env" "$company/.env"
  install -m 600 "$company/.env" "$env_file"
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
  local requested='' check=no file status _set arch current pending migration backup restoring previous target hash entry need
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
  offered=-
  notice=-
  # A failed health check can enter the ERR trap with stdin redirected.
  exec 4<&0
  trap finish EXIT
  status=$(state read) || fail "更新記録を読めません。管理者に記録の復旧を依頼してください。"
  read -r _set arch current pending migration backup _ _ restoring previous <<< "$status"
  env_file=$stage/env
  if [[ -f $company/.env ]]; then
    install -m 600 "$company/.env" "$env_file"
  elif [[ $current != - ]]; then
    fail "会社の設定がありません。.env を控えから戻してください。"
  fi
  if [[ $pending != - ]]; then
    unapplied=$pending
    issue=interrupted
    [[ $check == no ]] || fail "更新が途中です。niho-office update を実行してください。"
    recover "$current" "$migration" "$backup" "$restoring"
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
    read -r target hash migration entry
    read -r offered notice
  } < "$stage/plan"
  issue=failed
  unapplied=$offered
  if [[ $auto == yes && $target != - && $unapplied == - ]]; then unapplied=$target; fi
  checkpoint verified
  if [[ $current != - ]]; then
    verify active 2>"$stage/error" || reason
    if ! running "$current"; then
      issue=configuration
      fail "動いている物が導入した版と違います。niho-office compose up -d を実行してから、やり直してください。"
    fi
  fi
  if [[ $target == - || $target == "$current" ]]; then
    if [[ $check == no ]]; then prune "$current" "$previous" || :; fi
    printf '確認済み %s\n' "$current"
    return
  fi
  need=4
  if [[ $current == - ]]; then need=8; fi
  space "$need" || fail "空き容量が足りません。$need GB 以上を確保してください。"
  checkpoint checked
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
  if [[ ! -f $env_file ]]; then setup_company "$target"; fi
  pull "$target" || fail "イメージを取れません。配布元への接続を確認してください。"
  checkpoint pulled
  unapplied=$target
  if [[ $current == - ]]; then
    switch "$target" migrate
    running "$target"
    state commit "$entry"
  else
    state begin "$entry"
    trap 'rollback "$current"' ERR
    checkpoint recorded
    if [[ $migration == yes ]]; then stop_writers "$current"; fi
    backup=$(snapshot "$current")
    state backup "$backup"
    checkpoint backed-up
    switch "$target" migrate
    checkpoint switched
    running "$target"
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
  local status pending migration backup restoring
  status=$(state read)
  read -r _ _ _ pending migration backup _ _ restoring _ <<< "$status"
  if [[ $pending != - ]]; then
    recover "$1" "$migration" "$backup" "$restoring"
    fail "更新に失敗し、前の版に戻しました。更新の原因を確認してください。"
  fi
  fail "更新の記録を確認してください。"
}

lock() {
  if [[ ${1:-} == update && ${2:-} == --auto ]]; then
    flock -w 1800 "$3" || fail "控えか更新が進行中です。次の夜に確認します。"
  else
    flock -n "$3" || fail "控えか更新が進行中です。終わってから再実行してください。"
  fi
}

dispatch() {
  case ${1:-}:${2:-} in
    compose:ps|compose:logs|compose:top|compose:images|compose:config|compose:stats|compose:events|compose:port|compose:version) ;;
    *) exec 8<"$root/lock"; lock "${1:-}" "${2:-}" 8 ;;
  esac
  read -r company < "$root/company"
  read -r node < "$root/node"
  read -r owner < "$root/owner"
  [[ $owner =~ ^[1-9][0-9]*:[1-9][0-9]*$ ]] || fail "所有者の記録を確認してください。"
  [[ $company == /* && $node =~ ^ghcr.io/niho-life/niho-office-node@sha256:[a-f0-9]{64}$ ]] || fail "導入記録が違います。管理者に復旧を依頼してください。"
  local dir
  for dir in backups apps/web/own own-dist certs .caddy backups/.lock; do
    [[ -e $company/$dir && ! -L $company/$dir ]] || fail "会社の設定が違います。会社のフォルダを確認してください。"
  done
  [[ ! -L $company/.env && -f $company/backups/.lock ]] || fail "会社の設定が違います。.env と控えの場所を確認してください。"
  case ${1:-} in
    update)
      exec 9<"$company/backups/.lock"
      lock update "${2:-}" 9
      shift
      update "$@" ;;
    compose)
      shift
      local status current pending
      status=$(state read)
      read -r _ _ current pending _ _ <<< "$status"
      [[ $current != - && $pending == - ]] || fail "導入か更新が途中です。niho-office update を実行してください。"
      stage=$root
      env_file=$company/.env
      verify active || fail "設定一式が導入した版と違います。管理者に復旧を依頼してください。"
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
  [[ $EUID == 0 ]] || fail "管理者の権限が要ります。sudo で実行してください。"
  root=/opt/niho-office
  dispatch "$@"
fi
