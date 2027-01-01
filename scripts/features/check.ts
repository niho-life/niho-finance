import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { closure, registries } from "./graph.ts";
import { entries, names, root, selectedFeatures } from "./entries.ts";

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
if (readFileSync(inventory, "utf8") !== prepare(["attendance"]).inventory)
  throw new Error("Run npm run features:build -- attendance");
const declared = registries.flatMap((file) =>
  [
    ...readFileSync(resolve(root, file), "utf8").matchAll(/^import \{ \w+ \} from "\.\/(.+)";$/gm),
  ].map((match) => match[1]!),
);
for (const name of names) {
  const selected = selectedFeatures([name]);
  const graph = closure(entries(selected), { features: selected });
  if (name === "attendance") {
    const excluded = declared.filter((feature) => !selected.includes(feature));
    const roots = registries.map((file) => resolve(root, file));
    const other = closure(roots, { features: excluded });
    // The intersection records reviewed shared dependencies, including DB reads and UI primitives.
    const shared = new Set(
      readFileSync(resolve(import.meta.dirname, "shared.txt"), "utf8")
        .trim()
        .split("\n"),
    );
    for (const file of graph.keys()) {
      const name = relative(root, file);
      if (!other.has(file) || shared.has(name)) continue;
      const path = [];
      for (let current: string | null = file; current; current = graph.get(current) ?? null)
        path.unshift(relative(root, current));
      console.error(path.join(" -> "));
      process.exitCode = 1;
    }
  }
  console.log(
    name,
    graph.size,
    [...graph.keys()].reduce((n, file) => n + readFileSync(file, "utf8").split("\n").length, 0),
  );
}
