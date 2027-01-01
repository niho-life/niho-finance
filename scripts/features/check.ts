import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { closure, registries } from "./graph.ts";
import { entries, names, root, selectedFeatures } from "./entries.ts";

import { prepare, inventory } from "./build.ts";
if (readFileSync(inventory, "utf8") !== prepare(["attendance"]).inventory)
  throw new Error("Run npm run features:build -- attendance");
const declared = registries.flatMap((file) =>
  [
    ...readFileSync(resolve(root, file), "utf8").matchAll(/^import \{ \w+ \} from "\.\/(.+)";$/gm),
  ].map((match) => match[1]!),
);
const limits: Record<string, number> = {
  attendance: 37067,
  expenses: 96764,
  invoicing: 96258,
  payroll: 117310,
};
const roots = registries.map((file) => resolve(root, file));
const shared = new Set(
  readFileSync(resolve(import.meta.dirname, "shared.txt"), "utf8")
    .trim()
    .split("\n"),
);
for (const name of names) {
  const selected = selectedFeatures([name]);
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
