import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { closure, registries } from "./graph.ts";
import { entries, names, root, selectedFeatures } from "./entries.ts";

import { checkPaths, unusedExceptions } from "./paths.ts";
import { prepare, inventory } from "./build.ts";
import { checkHosts } from "./hosts.ts";

const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8")) as {
  version: string;
};
const heading = readFileSync(resolve(root, "CHANGELOG.md"), "utf8")
  .match(/^## (.*)$/m)?.[1]
  ?.match(/^(\d+\.\d+\.\d+)（\d{4}-\d{2}-\d{2}）$/);
if (!heading || heading[1] !== version)
  throw new Error("Update the first release in CHANGELOG.md to match package.json");
checkHosts();
const attendance = prepare(["attendance"]);
if (readFileSync(inventory, "utf8") !== attendance.inventory)
  throw new Error("Run npm run features:build -- attendance");
const declared = registries.flatMap((file) =>
  [
    ...readFileSync(resolve(root, file), "utf8").matchAll(/^import \{ \w+ \} from "\.\/(.+)";$/gm),
  ].map((match) => match[1]!),
);
const limits: Record<string, number> = {
  // 実測に 2% を加えて切り上げる。
  workflow: 34500,
  contracts: 57475,
  library: 43721,
  customers: 53685,
  attendance: 39990,
  expenses: 106837,
  invoicing: 108572,
  payroll: 121805,
};
const roots = registries.map((file) => resolve(root, file));
const shared = new Set(
  readFileSync(resolve(import.meta.dirname, "shared.txt"), "utf8")
    .trim()
    .split("\n"),
);
const used = new Set<string>();
for (const name of names) {
  const selected = selectedFeatures([name]);
  const plan = name === "attendance" ? attendance : prepare([name]);
  for (const error of checkPaths(plan, used)) {
    console.error(name, error);
    process.exitCode = 1;
  }
  const graph = closure(entries(selected), { features: selected });
  const own = closure(roots, { features: selected });
  const excluded = declared.filter((feature) => !selected.includes(feature));
  const other = closure(roots, { features: excluded });
  for (const file of graph.keys()) {
    if (!other.has(file) || own.has(file) || shared.has(relative(root, file))) continue;
    const path = [];
    for (let current: string | null = file; current; current = graph.get(current) ?? null)
      path.unshift(relative(root, current));
    console.error(name, path.join(" -> "));
    process.exitCode = 1;
  }
  const lines = [...graph.keys()].reduce(
    (n, file) => n + readFileSync(file, "utf8").split("\n").length,
    0,
  );
  console.log(name, graph.size, lines);
  if (lines > limits[name]!) {
    console.error(name, "exceeded line limit", limits[name]);
    process.exitCode = 1;
  }
}
for (const key of unusedExceptions(used)) {
  console.error("Unused path exception:", key);
  process.exitCode = 1;
}
