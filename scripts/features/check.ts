import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { closure, registries } from "./graph.ts";
import { entries, names, root, selectedFeatures } from "./entries.ts";

import { prepare, inventory } from "./build.ts";
if (readFileSync(inventory, "utf8") !== prepare(["attendance"]).inventory)
  throw new Error("Run npm run features:build -- attendance");
const declared = new Set(
  registries.flatMap((file) => {
    const source = ts.createSourceFile(
      file,
      readFileSync(resolve(root, file), "utf8"),
      ts.ScriptTarget.Latest,
    );
    return source.statements.flatMap((node) =>
      ts.isImportDeclaration(node) &&
      !node.importClause?.isTypeOnly &&
      ts.isStringLiteral(node.moduleSpecifier)
        ? [node.moduleSpecifier.text.slice(2)]
        : [],
    );
  }),
);
for (const name of names) {
  const selected = selectedFeatures([name]);
  const graph = closure(entries(selected), { features: selected });
  if (name === "attendance") {
    const excluded = [...declared].filter((feature) => !selected.includes(feature));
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
