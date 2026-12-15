#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 || ! "$1" =~ ^niho-finance-[a-zA-Z0-9][a-zA-Z0-9-]*$ ]]; then
  echo "使い方: scripts/worktree-finish.sh niho-finance-1" >&2
  exit 2
fi

workspace="codex/$1/workspace"
base=origin/main
cd "$(git rev-parse --show-toplevel)"

if [[ "$(git rev-parse --absolute-git-dir)" == "$(git rev-parse --path-format=absolute --git-common-dir)" ]]; then
  echo "連結したワークツリーで実行してください。" >&2
  exit 1
fi
if ! topic="$(git symbolic-ref --quiet --short HEAD)"; then
  echo "作業をブランチに残してから実行してください。" >&2
  exit 1
fi
if [[ -n "$(git status --porcelain --untracked-files=all)" ]]; then
  git status --short >&2
  echo "未コミットの変更があります。作業ブランチで内容を確認してください。" >&2
  exit 1
fi

if git show-ref --verify --quiet "refs/heads/$workspace"; then
  if ! git merge-base --is-ancestor "$workspace" "$base"; then
    echo "$workspace に $base に含まれないコミットがあります。" >&2
    exit 1
  fi
  git switch --no-guess --no-overwrite-ignore "$workspace"
  git -c merge.autostash=false merge --ff-only --no-overwrite-ignore "$base"
else
  git switch --no-overwrite-ignore --no-track -c "$workspace" "$base"
fi

if [[ "$(git rev-parse HEAD)" != "$(git rev-parse "$base")" || -n "$(git status --porcelain --untracked-files=all)" ]]; then
  echo "作業場所のブランチまたは差分を確認してください。" >&2
  exit 1
fi
printf '作業ブランチ %s を保持し、%s に戻りました。\n' "$topic" "$workspace"
