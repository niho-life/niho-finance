import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { closure } from "./graph.ts";
const root = resolve(import.meta.dirname, "../..");
const app = resolve(root, "apps/web/app");
const base = [
  "layout.tsx",
  "error.tsx",
  "not-found.tsx",
  "global-error.tsx",
  "(app)/not-found.tsx",
  "(app)/error.tsx",
  "(app)/layout.tsx",
  "(app)/page.tsx",
  "(app)/settings/page.tsx",
  "(app)/settings/export/page.tsx",
  "(app)/more/page.tsx",
  "me/layout.tsx",
  "me/page.tsx",
  "me/nav.tsx",
  "me/header.tsx",
  "me/error.tsx",
  "me/not-found.tsx",
];
const dirs = [
  "(app)/actions",
  "(app)/settings/features",
  "(app)/settings/users",
  "(app)/settings/chat",
  "(app)/settings/company",
  "(app)/settings/audit-log",
  "(app)/settings/integrations",
  "(app)/settings/export/download",
  "me/profile",
  "(app)/search",
  "setup",
  "forbidden",
  "sign-in",
  "sign-out",
  "api/health",
  "api/comments",
  "api/jobs/notifications",
  "api/jobs/webhooks",
  "api/jobs/tick",
  "api/jobs/integration-responses",
];
const registries = ["apps/web/features/index.ts", "packages/db/src/features/index.ts"];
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
const cases = {
  attendance: ["(app)/employees", "(app)/attendance", "(app)/leave", "me/attendance", "me/leave"],
  expenses: ["(app)/expenses", "me/expenses", "me/payment-requests", "me/preapprovals"],
  invoicing: ["(app)/sales", "(app)/invoices", "me/issue-requests"],
  payroll: ["(app)/payroll", "me/payslips", "me/year-end"],
};
function entriesFor(directories: readonly string[]) {
  const entries: string[] = [];
  for (const dir of directories) {
    entries.push(
      ...ts.sys.readDirectory(
        resolve(app, dir),
        [".ts", ".tsx"],
        ["**/*.test.*"],
        ["**/page.tsx", "**/layout.tsx", "**/route.ts"],
      ),
    );
  }
  return entries;
}
const foundation = [...base.map((file) => resolve(app, file)), ...entriesFor(dirs)];
foundation.push(resolve(app, "(app)/_comments/comment-panel.tsx"), resolve(app, "../proxy.ts"));
for (const [name, directories] of Object.entries(cases)) {
  const selected = name === "attendance" ? [name] : [name, "journal-export"];
  const entries = [...new Set([...foundation, ...entriesFor(directories)])];
  const graph = closure(entries, {
    features: selected,
  });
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
