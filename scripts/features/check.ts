import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { closure } from "./graph.ts";

const root = resolve(import.meta.dirname, "../..");
const app = resolve(root, "apps/web/app");
const entries = ["layout.tsx", "(app)/layout.tsx", "me/layout.tsx"].map((file) =>
  resolve(app, file),
);
for (const dir of [
  "(app)/employees",
  "(app)/attendance",
  "(app)/leave",
  "me/attendance",
  "me/leave",
]) {
  entries.push(...ts.sys.readDirectory(resolve(app, dir), [".ts", ".tsx"], ["**/*.test.*"]));
}
const graph = closure(entries, { features: ["attendance"] });
const forbidden = [
  /^packages\/db\/src\/(entries|invoices|payables|statements|documents|imports|expenses|expense-reports|fixed-assets|closing|payroll-runs|year-end|labor-insurance)(?:[.-]|\/)/,
  /^packages\/db\/src\/(payroll\.ts|payroll-(edit-draft|yearend|bonus)[.-]|features\/(books|payroll)[./])/,
  /^packages\/(importers|reader|reports|payroll\/data)\//,
  /^packages\/payroll\/src\/(run|bonus|year-end|withholding|social-insurance|employment-insurance|registry|tables)\./,
  /^apps\/web\/features\/(books|payroll)[./]/,
];
let lines = 0;
for (const file of graph.keys()) {
  lines += readFileSync(file, "utf8").split("\n").length;
  if (!forbidden.some((pattern) => pattern.test(relative(root, file)))) continue;
  const path: string[] = [];
  for (let current: string | null = file; current; current = graph.get(current) ?? null) {
    path.unshift(relative(root, current));
  }
  console.error(path.join(" -> "));
  process.exitCode = 1;
}
console.log(`attendance + layouts: ${graph.size} files, ${lines} lines`);
