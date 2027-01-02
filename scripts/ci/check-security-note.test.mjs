import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { check, hasNote, patterns } from "./check-security-note.mjs";

const list = "scripts/ci/security-paths.txt";
const main = "refs/remotes/origin/main";
const base = "a".repeat(40);
const head = "b".repeat(40);
const note = [
  "## 安全の確認",
  "- 変える守り: 利用者の確認",
  "- 断ることを確かめた試験: 未登録の利用者は 403",
].join("\n");

test("一覧の全行がファイルに当たる", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      encoding: "utf8",
    },
  ).split("\0");
  patterns(readFileSync(list, "utf8"), files);
  assert.throws(() => patterns("app/**/route.ts\nmissing/*", ["app/route.ts"]), /missing/);
  assert.throws(() => patterns("app/[a].ts", ["app/a.ts"]), /使えない/);
  assert.throws(() => patterns("", files), /空/);
});

test("本文の同じ節に両方の記入が要る", () => {
  assert.ok(hasNote(note));
  assert.ok(hasNote(note.replaceAll(":", "：").replaceAll("\n", "\r\n")));
  for (const body of [
    null,
    "## 安全の確認",
    note.replace("利用者の確認", "　"),
    note.replace("未登録の利用者は 403", "<!-- 説明 -->"),
    note.replace("変える守り", "守りの変更"),
    note.replace("断ることを確かめた試験", "試験"),
    note.replace("## 安全の確認", "### 安全の確認"),
    note.replace("- 断る", "## 別の節\n- 断る"),
    "> " + note,
    "```markdown\n" + note + "\n```",
    "<!--\n" + note + "\n-->",
  ])
    assert.equal(hasNote(body), false, body);
});

function inspect(changed, { before = "app/**/route.ts", after = before, body = null } = {}) {
  const files = ["app/route.ts", "app/a/b/route.ts", "settings.ts", "other.ts", list];
  const commands = {
    ["ls-tree -r --name-only -z " + main]: files
      .filter((file) => before || file !== list)
      .join("\0"),
    ["ls-tree -r --name-only -z " + head]: files
      .filter((file) => after || file !== list)
      .join("\0"),
    ["show " + main + ":" + list]: before,
    ["show " + head + ":" + list]: after,
    [`diff --no-renames --name-only -z ${base}...${head} --`]: changed.join("\0"),
  };
  check({ base: { sha: base }, head: { sha: head }, body }, (...args) => {
    const key = args.join(" ");
    assert.ok(Object.hasOwn(commands, key), key);
    return commands[key];
  });
}

test("重ねた PR は土台からの差分だけを見る", () => {
  inspect(["other.ts"]);
  inspect(["app/route.ts"], { body: note });
  assert.throws(() => inspect(["app/a/b/route.ts"]), /app\/a\/b\/route.ts[\s\S]*## 安全の確認/);
});

test("main と PR の一覧を合わせ、導入時は PR の一覧を使う", () => {
  assert.throws(() => inspect(["app/route.ts", list], { after: "settings.ts" }), /app\/route.ts/);
  assert.throws(() => inspect(["settings.ts", list], { after: "settings.ts" }), /settings.ts/);
  assert.throws(
    () => inspect(["settings.ts"], { before: null, after: "settings.ts" }),
    /settings.ts/,
  );
  assert.throws(() => inspect(["other.ts"], { after: "missing/**" }), /missing/);
  inspect(["other.ts"], { after: null });
  assert.throws(() => inspect(["app/route.ts"], { after: null }), /app\/route.ts/);
});

test("名前の変更は両側を調べ、削除も拾う", () => {
  for (const changed of [
    ["app/route.ts", "other.ts"],
    ["other.ts", "app/route.ts"],
    ["app/route.ts"],
  ])
    assert.throws(() => inspect(changed), /app\/route.ts/);
});
