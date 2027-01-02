#!/bin/bash
set -Eeuo pipefail
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
unset DOCKER_HOST DOCKER_CONTEXT DOCKER_CONFIG
exec 3>&2 2>/dev/null
fail() { printf '%s\n' "$1" >&3; exit 1; }
trap 'fail "導入に失敗しました。管理者に導入先の確認を依頼してください。"' ERR
[[ $EUID == 0 && $# == 4 ]] || fail "管理者の権限で install.sh <会社の場所> <機能> <根の公開鍵> <Node の SHA-256> を実行してください。"
root=/opt/niho-office
new=$root.new
rm -rf -- "$new"
company=$(realpath -e "$1")
set=$2
key=$3
node=ghcr.io/niho-life/niho-office-node@sha256:$4
[[ $company =~ ^/[a-zA-Z0-9_./-]+$ && $company != / && $company != "$root"* && $set =~ ^[a-z]+(-[a-z]+)*$ && $4 =~ ^[0-9a-f]{64}$ ]] || fail "導入先か引数が違います。導入手順を確認してください。"
[[ ! -L $root && ! -e /usr/local/bin/niho-office && ! -L /usr/local/bin/niho-office ]] || fail "導入済みです。niho-office update を実行してください。"
[[ -f $key && ! -L $company/.env ]] || fail "公開鍵か設定が違います。根の公開鍵と .env を確認してください。"
[[ $(head -n 1 "$key") == '-----BEGIN PUBLIC KEY-----' && $(wc -c < "$key") -le 128 ]] || fail "公開鍵の形式が違います。根の公開鍵を確認してください。"
fingerprint=$(sha256sum "$key")
fingerprint=${fingerprint%% *}
printf '根の公開鍵の指紋 %s\n文書の指紋を入力してください。\n' "$fingerprint" >&3
read -r confirmation
[[ $confirmation == "$fingerprint" ]] || fail "指紋が違います。購入時の文書を確認してください。"
case $(uname -sm) in
  "Linux x86_64") arch=amd64 ;;
  "Linux aarch64"|"Linux arm64") arch=arm64 ;;
  *) fail "対応する CPU がありません。Linux の x86_64 か arm64 を用意してください。" ;;
esac
[[ $(timedatectl show -p NTPSynchronized --value) == yes ]] || fail "時刻を確認できません。時刻の自動合わせを入にしてください。"
systemctl is-active --quiet apt-daily-upgrade.timer dnf-automatic-install.timer || fail "OS の自動更新を確認できません。自動更新の設定を確認してください。"
docker compose version >/dev/null
docker pull --platform "linux/$arch" "$node" >/dev/null
src=$(dirname "$(realpath "$0")")
if [[ -d $root ]]; then
  # Resume only the timer and command installation after the atomic rename.
  [[ $(cat "$root/company") == "$company" && $(cat "$root/node") == "$node" ]]
  [[ $(sha256sum "$root/tools/root.pem" | cut -d' ' -f1) == "$fingerprint" ]]
else
  owner=$(stat -c %u:%g "$company")
  [[ $owner != 0:* && $owner != *:0 ]] || fail "会社のフォルダの所有者が管理者です。実行用の利用者を所有者にしてください。"
  mkdir -m 700 "$new"
  mkdir "$new/tools" "$new/state" "$new/releases"
  install -m 644 "$src/"{format,verify,state,fetch}.mjs "$new/tools/"
  install -m 644 "$key" "$new/tools/root.pem"
  [[ $(sha256sum "$new/tools/root.pem" | cut -d' ' -f1) == "$fingerprint" ]]
  install -m 700 "$src/update.sh" "$new/niho-office"
  printf '%s\n' "$company" > "$new/company"
  printf '%s\n' "$node" > "$new/node"
  printf '%s\n' "$owner" > "$new/owner"
  touch "$new/lock"
  as_owner=(setpriv --reuid "${owner%:*}" --regid "${owner#*:}" --clear-groups)
  for dir in backups certs .caddy own-dist apps apps/web apps/web/own; do
    [[ ! -L $company/$dir ]]
    if [[ ! -d $company/$dir ]]; then
      "${as_owner[@]}" mkdir "$company/$dir"
    fi
  done
  [[ ! -L $company/backups/.lock ]]
  if [[ ! -e $company/backups/.lock ]]; then
    "${as_owner[@]}" touch "$company/backups/.lock"
  fi
  docker run --rm --pull=never --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
    --mount "type=bind,src=$new/tools,dst=/tools,readonly" --mount "type=bind,src=$new/state,dst=/state" \
    "$node" node /tools/state.mjs /state init "$set" "$arch"
  mv -T "$new" "$root"
fi
# The timer comes first, so that a failed first update is not left without the nightly check.
install -m 644 "$src/"niho-office-update.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now niho-office-update.timer
ln -s "$root/niho-office" /usr/local/bin/niho-office
exec "$root/niho-office" update 2>&3
