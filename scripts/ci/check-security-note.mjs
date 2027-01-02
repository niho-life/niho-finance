import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";

const list = "scripts/ci/security-paths.txt";
const main = "refs/remotes/origin/main";
const fields = ["変える守り", "断ることを確かめた試験"];

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function paths(output) {
  return output.split("\0").filter(Boolean);
}

export function patterns(source, files) {
  const rows = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!rows.length) throw new Error(`${list} が空です。`);
  for (const row of rows) {
    if (!/^[\w./*-]+$/.test(row) || row.split("/").some((part) => !part || part === "..")) {
      throw new Error(`使えないパターンです: ${JSON.stringify(row)}`);
    }
    if (!files.some((file) => posix.matchesGlob(file, row))) {
      throw new Error(`該当するファイルがありません: ${row}`);
    }
  }
  return rows;
}

export function hasNote(body) {
  const lines = (body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, "").split(/\r?\n/);
  let fence;
  let section = false;
  const filled = new Set();
  for (const line of lines) {
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (marker?.[1].startsWith(fence) && line.trim() === marker[1]) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    if (/^ {0,3}#{1,2}(?:\s|$)/.test(line)) {
      section = /^ {0,3}## +安全の確認\s*$/.test(line);
      filled.clear();
      continue;
    }
    if (!section) continue;
    const field = line.match(/^ {0,3}(?:[-*+] +)?([^:：]+)[:：](.*)$/);
    if (field && fields.includes(field[1].trim()) && /[\p{L}\p{N}]/u.test(field[2])) {
      filled.add(field[1].trim());
    }
    if (filled.size === fields.length) return true;
  }
  return false;
}

export function check(pr, run = git) {
  const base = pr.base.sha;
  const head = pr.head.sha;
  if (![base, head].every((sha) => /^[a-f0-9]{40}$/.test(sha)))
    throw new Error("PR の SHA が不正です。");
  const rules = new Set();
  for (const ref of [main, head]) {
    const files = paths(run("ls-tree", "-r", "--name-only", "-z", ref));
    // A branch from before the list has none.
    if (!files.includes(list)) continue;
    for (const row of patterns(run("show", `${ref}:${list}`), files)) rules.add(row);
  }
  const changed = paths(
    run("diff", "--no-renames", "--name-only", "-z", `${base}...${head}`, "--"),
  );
  const hits = changed.filter((file) => [...rules].some((row) => posix.matchesGlob(file, row)));
  if (!hits.length || hasNote(pr.body)) return;
  const shown = hits.slice(0, 8).map((file) => `  ${JSON.stringify(file).slice(0, 110)}`);
  if (hits.length > shown.length) shown.push(`  ほか ${hits.length - shown.length} 件`);
  throw new Error(
    [
      "守りのファイルを変更しています。",
      ...shown,
      "PR 本文に次の形で記入してください。",
      "## 安全の確認",
      "- 変える守り: ジョブの呼び出し元を確かめる",
      "- 断ることを確かめた試験: トークンなしの POST が 401 になることを確認",
    ].join("\n"),
  );
}

if (process.argv[2] === "--pr") {
  try {
    check(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).pull_request);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
