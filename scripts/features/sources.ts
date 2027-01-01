import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { listFiles } from "../../packages/parts/scripts/source-graph.ts";
import { entries, root } from "./entries.ts";
import { closure, registries, visitImports } from "./graph.ts";

const read = (file: string) => readFileSync(file, "utf8");
const config = ts.readConfigFile(join(root, "apps/web/tsconfig.json"), (path) =>
  ts.sys.readFile(path),
);
const options = ts.parseJsonConfigFileContent(
  config.config,
  ts.sys,
  join(root, "apps/web"),
).options;
const cache = ts.createModuleResolutionCache(root, (path) => path, options);

export function registry(source: string, features: readonly string[]) {
  const imports = [...source.matchAll(/^import \{ (\w+) \} from "\.\/(.+)";$/gm)];
  const retained = imports.filter((match) => features.includes(match[2]!));
  const names = retained.map((match) => match[1]);
  return source
    .replace(/^import \{ \w+ \} from "\.\/.+";\n/gm, "")
    .replace(/(export const features[^=]*= )\[[^\]]*\]/, "$1[" + names.join(", ") + "]")
    .replace(/^/, retained.map((match) => match[0] + "\n").join(""));
}

export function selectTests(files: Set<string>, candidates: string[], features: readonly string[]) {
  const tests = new Set<string>();
  for (const test of candidates) {
    const queue = new Set([test]);
    let allowed = true;
    for (const file of queue) {
      const content = read(file);
      const required = content.match(/^\/\/ Requires features: (.+)$/m)?.[1];
      if (required && !required.split(" ").every((name) => features.includes(name))) {
        allowed = false;
        break;
      }
      const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest);
      visitImports(
        source,
        (specifier) => {
          const module = ts.resolveModuleName(
            specifier,
            file,
            options,
            ts.sys,
            cache,
          ).resolvedModule;
          if (!module) {
            if (specifier.startsWith(".") || specifier.startsWith("@/")) allowed = false;
            return;
          }
          const path = module.resolvedFileName;
          if (files.has(path) || path.includes("/node_modules/")) return;
          if (path.includes("/test/") && !path.includes(".test.")) queue.add(path);
          else allowed = false;
        },
        { all: true },
      );
      if (!allowed) break;
    }
    if (allowed) for (const file of queue) tests.add(file);
  }
  return tests;
}

export function sources(features: readonly string[]) {
  const roots = [
    ...entries(features),
    ...registries,
    "apps/web/app/(app)/settings/partners/zengin-code.d.ts",
    "apps/web/next.config.ts",
    "apps/web/postcss.config.mjs",
    "apps/api/src/main.ts",
    "apps/api/scripts/build.mjs",
    "packages/db/prisma.config.ts",
    "packages/db/prisma/seed.ts",
    "packages/db/scripts/restore-snapshot.ts",
    "packages/db/scripts/own-migrate.mjs",
    "packages/db/test/support/global-setup.ts",
    "apps/web/scripts/own/link.mjs",
    "apps/web/scripts/own/link.test.mjs",
    "apps/web/samples/own/server.ts",
    "apps/web/samples/own/server.test.ts",
    "apps/web/lib/own/server.ts",
    "apps/web/lib/own/contract.ts",
    "eslint.config.mjs",
  ];
  const files = new Set(closure(roots, { features, all: true }).keys());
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
    "scripts/db",
    "scripts/features/tsconfig.json",
    "packages/db/prisma",
    "apps/web/public",
    "apps/web/samples/own",
    "apps/web/lib/pdf/fonts",
    "packages/reader/fixtures",
    "packages/importers/test/fixtures",
    "packages/payroll/data/2026/source",
    "packages/payroll/data/2027/source",
    "packages/reports/test/golden",
    "apps/web/test/fixtures",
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
    if (ts.sys.directoryExists(path)) listFiles(path).forEach((file) => files.add(file));
    else if (existsSync(path)) files.add(path);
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
  return {
    files: [...files].map((file) => relative(root, file)).sort(),
    workspaces: workspaces.sort(),
  };
}
