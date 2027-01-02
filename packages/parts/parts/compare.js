import { spawn } from "node:child_process";
import { opendirSync, readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, sep } from "node:path";

function manifest(dir) {
  const data = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (
    !data.name ||
    typeof data.name !== "string" ||
    !data.version ||
    typeof data.version !== "string" ||
    !statSync(join(dir, "cli.js")).isFile()
  )
    throw new Error(dir + " は部品のフォルダではありません");
  return data;
}

function* entries(dir) {
  const folder = opendirSync(dir);
  try {
    let entry;
    while ((entry = folder.readSync())) yield entry;
  } finally {
    folder.closeSync();
  }
}

function* samples(dir) {
  for (const operation of entries(dir)) {
    if (!operation.isDirectory()) continue;
    for (const file of entries(join(dir, operation.name))) {
      if (file.isFile() && file.name.endsWith(".json")) yield join(operation.name, file.name);
    }
  }
}

async function calculate(dir, operation, input) {
  const child = spawn(process.execPath, [join(dir, "cli.js"), operation], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exit = new Promise((resolve) => {
    child.on("error", () => resolve(null));
    child.on("close", resolve);
  });
  child.stdin.on("error", () => {});
  child.stdin.end(input);
  const output = [];
  for await (const chunk of child.stdout) output.push(chunk);
  const status = await exit;
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(output)),
    );
    if (
      status === 0 &&
      Object.hasOwn(value, "result") &&
      Array.isArray(value.basis) &&
      value.basis.every((row) => typeof row?.id === "string")
    ) {
      return { result: value.result, basis: value.basis.map(({ id }) => ({ id })) };
    }
    if (status !== 0 && typeof value?.error?.code === "string" && value.error.code) {
      const { code, errors } = value.error;
      const fields = Array.isArray(errors) ? errors.map((row) => row?.field).filter(Boolean) : [];
      return {
        error: status === 1 ? code : "終了コード " + status,
        detail: [status === 1 ? null : code, ...fields].filter(Boolean).join(" "),
      };
    }
  } catch {
    // The output may contain the input.
  }
  return {
    error: status === null ? "実行できません" : "終了コード " + status,
    detail: "結果を読み取れません",
  };
}

function compare(before, after, path, difference) {
  if (before === after) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    difference(path + ".length", before.length, after.length);
    for (let i = 0; i < Math.min(before.length, after.length); i++) {
      compare(before[i], after[i], path + "[" + i + "]", difference);
    }
  } else if (
    before &&
    after &&
    typeof before === "object" &&
    typeof after === "object" &&
    !Array.isArray(before) &&
    !Array.isArray(after)
  ) {
    for (const key of Object.keys(before)) {
      compare(
        before[key],
        Object.hasOwn(after, key) ? after[key] : undefined,
        path + "." + key,
        difference,
      );
    }
  } else {
    difference(path, before, after);
  }
}

function judge(file, before, after) {
  if (before.error === "UNSUPPORTED_PERIOD") {
    if (!after.error) return "新しく計算できる";
    if (after.error === "UNSUPPORTED_PERIOD") return "まだ計算できない";
  }
  const lines = [];
  let count = 0;
  const show = (value) => (value === undefined ? "なし" : JSON.stringify(value));
  function difference(path, oldValue, newValue) {
    if (oldValue === newValue) return;
    count++;
    if (lines.length < 10) lines.push(path + " 前 " + show(oldValue) + " 新 " + show(newValue));
  }
  if (before.error || after.error) {
    const describe = (value) => (value.error ? value.error + " " + value.detail : "計算できた");
    lines.push("結果 前 " + describe(before) + " 新 " + describe(after));
  } else {
    compare(before.result, after.result, "result", difference);
    compare(before.basis, after.basis, "basis", difference);
    if (!count) return "同じ";
    if (count > 10) lines.push("ほか " + (count - 10) + " 件");
  }
  console.log(["人が見る " + file, ...lines].join("\n"));
  return "人が見る";
}

async function main() {
  const [previous, folder] = process.argv.slice(2);
  if (process.argv.length !== 4 || !previous || !folder) return 2;
  const current = import.meta.dirname;
  const before = manifest(previous);
  const after = manifest(current);
  if (before.name !== after.name) {
    console.error("部品の名前が違います");
    return 2;
  }
  const counts = { 同じ: 0, 新しく計算できる: 0, まだ計算できない: 0, 人が見る: 0 };
  const files = samples(folder);
  async function worker() {
    for (const file of files) {
      const input = readFileSync(join(folder, file));
      const operation = file.split(sep)[0];
      const oldAnswer = await calculate(previous, operation, input);
      const newAnswer = await calculate(current, operation, input);
      counts[judge(file, oldAnswer, newAnswer)]++;
    }
  }
  await Promise.all(Array.from({ length: availableParallelism() }, worker));
  if (!Object.values(counts).some(Boolean)) {
    console.error("見本がありません");
    return 2;
  }
  const ok = counts.人が見る === 0 && counts.同じ > 0;
  console.log("前の版 " + before.version);
  console.log("新しい版 " + after.version);
  for (const [name, count] of Object.entries(counts)) console.log(name + " " + count + " 件");
  console.log(ok ? "そのまま入れ替えてよい" : "人が見る");
  return ok ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error("比べられません " + error.message);
  process.exitCode = 2;
}
if (process.exitCode === 2)
  console.error("使い方 node compare.js <前の版のフォルダ> <見本のフォルダ>");
