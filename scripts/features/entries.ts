import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";
import { routeOwner } from "../../apps/web/lib/feature-route.ts";
export const root = resolve(import.meta.dirname, "../..");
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
  "(app)/settings/own",
  "own",
  "(app)/settings/export/download",
  "me/profile",
  "(app)/search",
  "setup",
  "forbidden",
  "sign-in",
  "sign-out",
  "api/own",
  "branding",
  "api/jobs/backup",
  "api/health",
  "api/comments",
  "api/jobs/notifications",
  "api/jobs/webhooks",
  "api/jobs/tick",
  "api/jobs/integration-responses",
];
function entriesFor(directories: readonly string[]) {
  const entries: string[] = [];
  for (const dir of directories) {
    if (dir.endsWith("/page.tsx") || dir.endsWith("/route.ts")) {
      entries.push(resolve(app, dir));
      continue;
    }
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
foundation.push(
  resolve(app, "(app)/_comments/comment-panel.tsx"),
  resolve(app, "../proxy.ts"),
  resolve(app, "../instrumentation.ts"),
);

export const names = [
  "attendance",
  "expenses",
  "invoicing",
  "payroll",
  "customers",
  "workflow",
  "contracts",
  "library",
  "ai",
];
export function selectedFeatures(requested: string[]) {
  if (!requested.length || requested.some((name) => !names.includes(name) && name !== "calendar"))
    throw new Error("Choose: " + names.join(", "));
  const selected = [...new Set(requested)].sort();
  if (
    selected.includes("calendar") &&
    !selected.some((name) =>
      ["attendance", "customers", "contracts", "expenses", "payroll"].includes(name),
    )
  )
    throw new Error("Choose a calendar source alongside calendar");
  if (selected.includes("customers")) selected.push("deal-profit", "hours");
  return selected.some((name) => ["expenses", "invoicing", "payroll"].includes(name))
    ? [...selected, "journal-export"]
    : selected;
}

export function entries(features: readonly string[]) {
  const groups = [...new Set([...features, "customers", "deal-profit", "hours"])].map((name) => {
    const file = ts.resolveModuleName(
      "./" + name,
      resolve(app, "../features/index.ts"),
      { moduleResolution: ts.ModuleResolutionKind.Bundler },
      ts.sys,
    ).resolvedModule;
    if (!file) throw new Error("Missing feature: " + name);
    const source = ts.createSourceFile(
      file.resolvedFileName,
      readFileSync(file.resolvedFileName, "utf8"),
      ts.ScriptTarget.Latest,
    );
    const declaration = source.statements
      .filter(ts.isVariableStatement)
      .flatMap((node) => node.declarationList.declarations)
      .find(
        (node) =>
          node.name.getText(source) ===
          name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()),
      );
    const object = declaration?.initializer;
    const routes =
      object &&
      ts.isObjectLiteralExpression(object) &&
      object.properties.find((node) => node.name?.getText(source) === "routes");
    if (
      !routes ||
      !ts.isPropertyAssignment(routes) ||
      !ts.isArrayLiteralExpression(routes.initializer)
    )
      throw new Error("Missing routes: " + name);
    const paths = routes.initializer.elements.map((node) => {
      if (!ts.isStringLiteral(node)) throw new Error("Invalid route: " + name);
      return node.text;
    });
    return { name, routes: paths };
  });
  const routes = groups
    .filter((group) => features.includes(group.name))
    .flatMap((group) => group.routes);
  const pages = entriesFor(routes).filter((file) => {
    const owner = routeOwner(relative(app, file), groups);
    return owner && features.includes(owner.name);
  });
  const uploads = features.includes("contracts")
    ? entriesFor([
        "api/documents/prepare",
        "api/documents/upload",
        "api/documents/complete",
        "api/jobs/read-document",
      ])
    : [];
  return [...new Set([...foundation, ...pages, ...uploads])];
}
