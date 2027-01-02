#!/bin/sh
set -u
export LC_ALL=C

usage() {
  printf '%s\n' '使い方: sh check-server.sh [--url https://…] [--issuer https://…]'
}

url=''
issuer=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --help) usage; exit 0 ;;
    --url|--issuer)
      case "${2-}" in
        https://?*) ;;
        *) printf '%s\n' 'https の URL を指定してください。' >&2; exit 2 ;;
      esac
      if [ "$1" = --url ]; then url=$2; else issuer=$2; fi
      shift 2 ;;
    *) printf '%s\n' '知らない引数です。--help で使い方を確認してください。' >&2; exit 2 ;;
  esac
done

# 外部コマンドの診断やサーバーの情報をそのまま出さない。
exec 2>/dev/null
platform() {
  value=$(uname "$1" | tr -cd 'A-Za-z0-9_.-')
  printf '%s' "${value:-unknown}"
}

os=$(platform -s)
arch=$(platform -m)
docker=missing
compose=null
memory=null
root=/
if command -v docker >/dev/null; then
  if info=$(docker info 2>&1); then
    docker=ok
    bytes=$(docker info --format '{{.MemTotal}}') || bytes=''
    case "$bytes" in
      ''|*[!0-9]*) ;;
      *) memory=$(awk -v bytes="$bytes" 'BEGIN {printf "%.0f", int(bytes / 1048576)}') ;;
    esac
    path=$(docker info --format '{{.DockerRootDir}}') || path=''
    case "$path" in /*) root=$path ;; esac
  elif printf '%s\n' "$info" | grep -qi 'permission denied'; then
    docker=denied
  else
    docker=not_responding
  fi
  version=$(docker compose version --short) || version=''
  major=$(printf '%s\n' "$version" | awk 'NR==1 && /^v?[0-9]+/ {sub(/^v/, ""); match($0, /[0-9]+/); printf "%.0f", substr($0, RSTART, RLENGTH)+0}')
  compose=${major:-null}
fi
if [ "$memory" = null ]; then
  total=$(awk '/^MemTotal:/ && $2 ~ /^[0-9]+$/ {printf "%.0f", int($2 / 1024); exit}' /proc/meminfo)
  memory=${total:-null}
fi

disk_space() {
  blocks=$(df -Pk "$1") || return 1
  printf '%s\n' "$blocks" | awk 'NR==2 && $4 ~ /^[0-9]+$/ {printf "%.0f", int($4 / 1024)}'
}
disk=$(disk_space "$root")
if [ -z "$disk" ] && [ "$root" != / ]; then disk=$(disk_space /); fi
disk=${disk:-null}

sync=$(timedatectl show -p NTPSynchronized --value) || sync=''
case "$sync" in
  yes) clock=synced ;;
  no) clock=unsynced ;;
  *) clock=unknown ;;
esac

updates=unknown
if systemctl is-active --quiet apt-daily-upgrade.timer dnf-automatic-install.timer; then
  updates=active
fi

request() {
  curl -q --globoff --max-time 10 --proto '=https' -sS "$@"
}
responds() {
  code=$(request -o /dev/null -w '%{http_code}' "$1") || return 1
  case "$code" in [1-5][0-9][0-9]) return 0 ;; *) return 1 ;; esac
}

registry=unknown
certificate=not_checked
discovery=not_checked
if command -v curl >/dev/null; then
  registry=unreachable
  if responds https://registry-1.docker.io/v2/ && responds https://registry.npmjs.org/-/ping; then
    registry=reachable
  fi
  if [ -n "$url" ]; then
    request -o /dev/null "$url"
    case $? in
      0) certificate=ok ;;
      6) certificate=dns ;;
      35|51|58|60|77) certificate=tls ;;
      *) certificate=no_answer ;;
    esac
  fi
  if [ -n "$issuer" ]; then
    discovery=failed
    if response=$(request -w '\n%{http_code}' "${issuer%/}/.well-known/openid-configuration") &&
       [ "$(printf '%s\n' "$response" | tail -n 1)" = 200 ] &&
       printf '%s\n' "$response" | grep -q '"issuer"'; then
      discovery=ok
    fi
  fi
fi

printf '{"tool":"niho-install-check","schema":1,"os":"%s","arch":"%s","docker":"%s","composeMajor":%s,"memoryMiB":%s,"freeDiskMiB":%s,"clock":"%s","updates":"%s","registry":"%s","url":"%s","issuer":"%s"}\n' \
  "$os" "$arch" "$docker" "$compose" "$memory" "$disk" "$clock" "$updates" "$registry" "$certificate" "$discovery"
