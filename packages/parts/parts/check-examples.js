// examples/<操作>.json を入力にして cli.js を動かし、examples/<操作>.expected.json と比べる.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { deepStrictEqual } from "node:assert";
import { fileURLToPath } from "node:url";

const dir = new URL("./", import.meta.url);
const cli = fileURLToPath(new URL("../cli.js", import.meta.url));
const names = readdirSync(dir)
  .filter((name) => name.endsWith(".json") && !name.endsWith(".expected.json"))
  .map((name) => name.slice(0, -".json".length));
for (const name of names) {
  const output = execFileSync(process.execPath, [cli, name], {
    input: readFileSync(new URL(`${name}.json`, dir)),
    encoding: "utf8",
  });
  const expected = readFileSync(new URL(`${name}.expected.json`, dir), "utf8");
  deepStrictEqual(JSON.parse(output), JSON.parse(expected), name);
  console.log(`ok ${name}`);
}
