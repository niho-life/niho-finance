import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
const manifest = (name: string, version: string) =>
  JSON.stringify({ name, version, type: "module" });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "compare-"));
  for (const version of ["old", "new"]) {
    const dir = join(root, version);
    mkdirSync(dir);
    writeFileSync(join(dir, "package.json"), manifest("example", version));
    writeFileSync(
      join(dir, "cli.js"),
      `
import { readFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const value = input["${version}"];
if (value === "broken") {
  console.log(input.secret);
} else if (typeof value === "string") {
  console.log(JSON.stringify({error:{code:value,errors:[{field:"required"}]}}));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({result:value,basis:[{id:input["${version}Id"] ?? "a"}]}));
  process.exitCode = input["${version}Exit"] ?? 0;
}
`,
    );
  }
  copyFileSync(new URL("../parts/compare.js", import.meta.url), join(root, "new/compare.js"));
  mkdirSync(join(root, "samples/pay"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function sample(name: string, old: unknown, next: unknown, options = {}) {
  writeFileSync(
    join(root, "samples/pay", name + ".json"),
    JSON.stringify({ old, new: next, secret: "PRIVATE", ...options }),
  );
}
function run(...args: string[]) {
  return spawnSync(process.execPath, ["new/compare.js", ...args], { cwd: root, encoding: "utf8" });
}
const compare = () => run("old", "samples");
const missing = "UNSUPPORTED_PERIOD";
const result = { amount: 100, rows: [{ value: 1 }] };

it("accepts only additions and newly supported periods alongside matching samples", () => {
  sample("same", result, result);
  sample("extra", result, { ...result, rows: [{ value: 1, label: "追加" }], extra: 20 });
  sample("new", missing, result);
  sample("later", missing, missing);
  const { status, stdout } = compare();
  expect(status).toBe(0);
  for (const line of [
    "同じ 2 件",
    "新しく計算できる 1 件",
    "まだ計算できない 1 件",
    "人が見る 0 件",
    "そのまま入れ替えてよい",
    "前の版 old",
    "新しい版 new",
  ])
    expect(stdout).toContain(line);
});

it("reports differences, errors and failed commands without printing the input", () => {
  sample("amount", result, { ...result, amount: 99 });
  sample("table", result, result, { newId: "b" });
  sample("required", result, "INVALID_INPUT");
  sample("lost", result, missing);
  sample("invalid", "INVALID_INPUT", "INVALID_INPUT");
  sample("length", result, { ...result, rows: [] });
  sample("broken", result, "broken");
  sample("unknown", result, result, { oldExit: 2 });
  sample("defect", result, result, { newExit: 3 });
  sample("many", Array(12).fill(1) as number[], Array(12).fill(2) as number[]);
  const { status, stdout, stderr } = compare();
  expect(status).toBe(1);
  for (const line of [
    "人が見る 10 件",
    "pay/amount.json",
    "result.amount 前 100 新 99",
    'basis[0].id 前 "a" 新 "b"',
    "INVALID_INPUT required",
    "UNSUPPORTED_PERIOD",
    "result.rows.length",
    "終了コード 2",
    "終了コード 3",
    "ほか 2 件",
  ])
    expect(stdout).toContain(line);
  expect(stdout).not.toContain("result[10]");
  expect(stdout + stderr).not.toContain("PRIVATE");
});

it("requires at least one match", () => {
  sample("later", missing, missing);
  const { status, stdout } = compare();
  expect(status).toBe(1);
  expect(stdout).toContain("まだ計算できない 1 件");
  expect(stdout.trimEnd().endsWith("人が見る")).toBe(true);
});

it("rejects missing samples, wrong arguments and different parts", () => {
  expect(compare().status).toBe(2);
  sample("same", result, result);
  expect(run("old").status).toBe(2);
  expect(run("old", "samples", "extra").status).toBe(2);
  const notPart = run("samples", "samples");
  expect(notPart.status).toBe(2);
  expect(notPart.stderr).toContain("比べられません");
  writeFileSync(join(root, "old/package.json"), manifest("other", "old"));
  expect(compare().status).toBe(2);
});
