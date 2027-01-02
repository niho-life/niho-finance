import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { listFiles } from "../../packages/parts/scripts/source-graph.ts";
import { entries, root } from "./entries.ts";
import { closure, registries, walker, entrance } from "./graph.ts";

const read = (file: string) => readFileSync(file, "utf8");
export function registry(source: string, features: readonly string[]) {
  const imports = [...source.matchAll(/^import \{ (\w+) \} from "\.\/(.+)";$/gm)];
  const retained = imports.filter((match) => features.includes(match[2]!));
  // The order is the order on the screen (the tabs of 顧客・案件).
  const order = source.match(/export const features[^=]*= \[([^\]]*)\]/)![1]!.split(/[\s,]+/);
  const names = retained
    .map((match) => match[1]!)
    .sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return source
    .replace(/^import \{ \w+ \} from "\.\/.+";\n/gm, "")
    .replace(/(export const features[^=]*= )\[[^\]]*\]/, "$1[" + names.join(", ") + "]")
    .replace(/^/, retained.map((match) => match[0] + "\n").join(""));
}

export function selectTests(files: Set<string>, candidates: string[], features: readonly string[]) {
  const tests = new Set<string>();
  const walk = walker(candidates, { features, all: true });
  for (const test of candidates) {
    const paths = [...walk([test], files).keys()].filter((file) => !files.has(file));
    if (
      paths.some((file) => {
        if (file !== test && (!file.includes("/test/") || file.includes(".test."))) return true;
        const required = read(file).match(/^\/\/ Requires features: (.+)$/m)?.[1];
        return required && !required.split(" ").every((name) => features.includes(name));
      })
    )
      continue;
    for (const file of paths) tests.add(file);
  }
  return tests;
}

export function sampleDirs(features: readonly string[]) {
  const dirs = [];
  if (features.some((name) => ["books", "expenses", "invoicing"].includes(name)))
    dirs.push("apps/web/samples/own");
  if (features.some((name) => ["attendance", "payroll"].includes(name)))
    dirs.push("apps/web/samples/own-employees");
  return dirs;
}

// Only the visit sample's entry declarations depend on the partner page and invoice reads.
export function visitSample(
  source: ts.SourceFile,
  partner: boolean,
  invoices: boolean,
  customers = false,
) {
  const entry = source.statements.find(ts.isExportAssignment)?.expression;
  const config = entry && ts.isCallExpression(entry) && entry.arguments[0];
  if (!config || !ts.isObjectLiteralExpression(config)) throw new Error("Invalid visit sample");
  const fields = config.properties.filter((field) => {
    const key = field.name?.getText(source);
    if (key === "items" || key === "cards") return partner;
    if (key === "changes") return invoices;
    return true;
  });
  if (!customers) {
    const items = fields.find((f) => f.name?.getText(source) === "items");
    if (
      items &&
      ts.isPropertyAssignment(items) &&
      ts.isObjectLiteralExpression(items.initializer)
    ) {
      const kept = items.initializer.properties.filter(
        (f) => f.name?.getText(source) === "partner",
      );
      if (kept.length !== items.initializer.properties.length) {
        const text =
          source.text.slice(0, items.initializer.getStart(source)) +
          "{" +
          kept.map((f) => f.getFullText(source)).join(",") +
          ",\n  }" +
          source.text.slice(items.initializer.end);
        return visitSample(
          ts.createSourceFile(source.fileName, text, ts.ScriptTarget.Latest),
          partner,
          invoices,
        );
      }
    }
  }
  if (fields.length === config.properties.length) return source.text;
  const body = fields.map((field) => field.getFullText(source)).join(",");
  const end = body.includes("\n") ? ",\n}" : " }";
  return (
    source.text.slice(0, config.getStart(source)) + "{" + body + end + source.text.slice(config.end)
  );
}

export function sources(features: readonly string[]) {
  const samples = sampleDirs(features);
  const roots = [
    ...samples.flatMap((dir) => [dir + "/server.ts", dir + "/server.test.ts", dir + "/web.tsx"]),
    ...entries(features),
    ...registries,
    ...(features.includes("attendance") && features.length === 1
      ? []
      : ["apps/web/app/(app)/settings/partners/zengin-code.d.ts"]),
    "apps/web/next.config.ts",
    "apps/web/postcss.config.mjs",
    "apps/api/src/main.ts",
    "apps/api/scripts/build.mjs",
    "packages/offsite/scripts/build.mjs",
    "packages/offsite/src/main.ts",
    "packages/db/prisma.config.ts",
    "packages/db/prisma/seed.ts",
    "packages/db/scripts/restore-snapshot.ts",
    "packages/db/scripts/own-migrate.mjs",
    "packages/db/test/support/global-setup.ts",
    "apps/web/scripts/own/link.mjs",
    "apps/web/scripts/own/link.test.mjs",
    "apps/web/lib/own/server.ts",
    "apps/web/lib/own/web.tsx",
    "apps/web/lib/own/changes.ts",
    "apps/web/lib/own/detail.tsx",
    "eslint.config.mjs",
  ];
  const files = new Set(closure(roots, { features, all: true }).keys());
  // The importers entry point re-exports these from the ledger even when a feature only
  // consumes another importer export. Keep the ledger exports available in the sliced build.
  if (files.has(join(root, "packages/importers/src/index.ts"))) {
    files.add(join(root, "packages/ledger/src/csv-decode.ts"));
    files.add(join(root, "packages/ledger/src/csv-table.ts"));
  }
  for (const file of files) {
    if (file.endsWith(".css")) {
      for (const match of read(file).matchAll(/@import\s+(?:url\()?["']([^"']+)["']/g)) {
        const path = resolve(dirname(file), match[1]!);
        if (existsSync(path)) files.add(path);
      }
    }
  }
  const workspaces = [
    ...new Set(
      [...files]
        .map((file) => relative(root, file).split("/").slice(0, 2).join("/"))
        .filter((dir) => /^(apps|packages)\//.test(dir)),
    ),
  ];
  const paths = [
    "LICENSE",
    "CHANGELOG.md",
    "tsconfig.base.json",
    ".prettierrc.json",
    ".prettierignore",
    "ops/job-schedules.tsv",
    "docs/integration/samples",
    "scripts/db",
    "scripts/features/tsconfig.json",
    "packages/db/prisma",
    "apps/web/public",
    "apps/web/samples/AGENTS.md",
    ...samples,
    "apps/web/lib/pdf/fonts",
    "apps/web/test/fixtures",
    ...(workspaces.includes("packages/reader") ? ["packages/reader/fixtures"] : []),
    ...(workspaces.includes("packages/importers") ? ["packages/importers/test/fixtures"] : []),
    ...(workspaces.includes("packages/reports") ? ["packages/reports/test/golden"] : []),
    ...(features.includes("payroll")
      ? ["packages/payroll/data/2026/source", "packages/payroll/data/2027/source"]
      : []),
  ];
  for (const dir of workspaces)
    paths.push(
      ...ts.sys.readDirectory(
        join(root, dir),
        undefined,
        ["node_modules", ".next", "dist"],
        ["tsconfig*.json", "vitest*.config.ts", "vitest.config.mts", "src/**/*.d.ts"],
      ),
    );
  for (const item of paths) {
    const path = resolve(root, item);
    if (ts.sys.directoryExists(path)) {
      // TypeScript fixtures must follow their tests, including their own imports.
      for (const file of listFiles(path)) {
        if (file.includes("/test/fixtures/") && /\.tsx?$/.test(file)) continue;
        files.add(file);
      }
    } else if (existsSync(path)) files.add(path);
  }
  const candidates = workspaces.flatMap((dir) =>
    ts.sys.readDirectory(
      join(root, dir),
      [".ts", ".tsx", ".mjs"],
      ["node_modules", ".next", "dist", "own", ".own", "samples"],
      ["test/**/*.test.*", "lib/**/*.test.*", "scripts/**/*.db.test.mjs"],
    ),
  );
  const tests = selectTests(files, candidates, features);
  for (const file of tests) files.add(file);
  if (tests.has(resolve(root, "packages/payroll/test/kenpo-table.test.ts")))
    files.add(resolve(root, "packages/payroll/data/2026/source/kyokai-kenpo-kanagawa.csv"));
  const rewritten = new Map<string, string>();
  for (const file of files) {
    const name = relative(root, file);
    if (name === "ops/job-schedules.tsv") {
      const jobs = new Set([
        "tick",
        "backup",
        "notifications",
        "webhooks",
        "integration-responses",
      ]);
      if (features.includes("expenses")) jobs.add("evidence-staging");
      if (features.includes("invoicing")) jobs.add("invoice-pdfs");
      if (files.has(join(root, "apps/web/app/api/jobs/read-document/route.ts")))
        jobs.add("read-document");
      rewritten.set(
        name,
        read(file)
          .split("\n")
          .filter((line, index) => !index || !line || jobs.has(line.split("\t")[0]!))
          .join("\n"),
      );
    } else if (registries.includes(name)) rewritten.set(name, registry(read(file), features));
    else if (name === "apps/web/samples/own/server.ts" || name === "apps/web/samples/own/web.tsx")
      rewritten.set(
        name,
        visitSample(
          ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest),
          files.has(join(root, "apps/web/app/(app)/settings/partners/[id]/page.tsx")),
          features.includes("invoicing"),
          features.includes("customers"),
        ),
      );
    else if (/^packages\/[^/]+\/src\/index\.ts$/.test(name))
      rewritten.set(
        name,
        entrance(ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest), files),
      );
  }
  return {
    rewritten,
    files: [...files].map((file) => relative(root, file)).sort(),
    workspaces: workspaces.sort(),
  };
}
