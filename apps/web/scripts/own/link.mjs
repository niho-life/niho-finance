import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  cpSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { visitImports } from "../../../../scripts/features/graph.ts";

const web = resolve(import.meta.dirname, "../..");
const root = resolve(web, "../..");
const output = join(web, ".own");
const allowed = new Set(["#finance/server", "#finance/web", "react", "zod"]);
const details = {
  partner: ["settings/partners"],
  invoice: ["invoices", "sales/receipts"],
  payable: ["payables"],
  entry: ["entries"],
};

function check(dir, folder, graph) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (entry.isSymbolicLink() || ["node_modules", "package.json"].includes(entry.name))
      throw new Error(`own: ${relative(dir, file)}`);
    if (entry.isDirectory()) {
      check(dir, file, graph);
      continue;
    }
    if (!entry.isFile()) throw new Error("own: regular files only");
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    if (source.referencedFiles.length || source.typeReferenceDirectives.length)
      throw new Error("own: reference directives");
    const imports = [];
    graph.set(file, imports);
    visitImports(
      source,
      (specifier) => {
        if (allowed.has(specifier)) {
          imports.push(specifier);
          return;
        }
        if (specifier === "vitest" && /\.test\.tsx?$/.test(file)) return;
        if (/^\.\.?\//.test(specifier)) {
          const module = ts.resolveModuleName(
            specifier,
            file,
            {
              moduleResolution: ts.ModuleResolutionKind.Bundler,
              allowJs: true,
              resolveJsonModule: true,
            },
            ts.sys,
          ).resolvedModule;
          if (
            module &&
            realpathSync(module.resolvedFileName).startsWith(dir + sep) &&
            resolve(dirname(file), specifier).startsWith(dir + sep)
          ) {
            imports.push(realpathSync(module.resolvedFileName));
            return;
          }
        }
        throw new Error(`own: ${relative(dir, file)}: ${specifier}`);
      },
      { base: dir, all: true },
    );
  }
}

function declarations(file, web) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const exp = source.statements.find(ts.isExportAssignment)?.expression;
  if (
    !exp ||
    !ts.isCallExpression(exp) ||
    !ts.isIdentifier(exp.expression) ||
    exp.expression.text !== (web ? "defineOwnWeb" : "defineOwn")
  )
    return {};
  const obj = exp.arguments[0];
  if (!obj || !ts.isObjectLiteralExpression(obj)) throw new Error("own: use a literal declaration");
  function members(node) {
    if (!ts.isObjectLiteralExpression(node)) throw new Error("own: use literal keys");
    const properties = new Map();
    for (const prop of node.properties) {
      if (
        (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) ||
        (!ts.isIdentifier(prop.name) && !ts.isStringLiteral(prop.name)) ||
        properties.has(prop.name.text)
      )
        throw new Error("own: invalid or duplicate key");
      properties.set(prop.name.text, ts.isPropertyAssignment(prop) ? prop.initializer : prop.name);
    }
    return properties;
  }
  const fields = members(obj);
  if (fields.has("changes")) members(fields.get("changes"));
  const items = fields.has("items") ? [...members(fields.get("items")).keys()] : [];
  if (web && [...fields.keys()].some((key) => key !== "pages" && key !== "cards"))
    throw new Error("own: web.tsx accepts only pages and cards");
  const views = Object.fromEntries(
    ["pages", "cards"].map((key) => {
      const value = fields.get(key);
      if (!value) return [key, []];
      if (web) return [key, [...members(value).keys()]];
      if (!ts.isArrayLiteralExpression(value)) throw new Error("own: use a literal list");
      const names = value.elements.map((item) => {
        const name = members(item).get(key === "pages" ? "path" : "on");
        if (!name || !ts.isStringLiteral(name))
          throw new Error("own: expected literal path or target");
        return name.text;
      });
      if (new Set(names).size !== names.length) throw new Error("own: duplicate " + key);
      return [key, names];
    }),
  );
  return { ...views, items };
}
function checkWeb(dir, graph) {
  const entry = join(dir, "web.tsx");
  const server = declarations(join(dir, "server.ts"), false);
  const client = existsSync(entry) ? declarations(entry, true) : {};
  for (const key of ["pages", "cards"]) {
    if (JSON.stringify((server[key] ?? []).sort()) !== JSON.stringify((client[key] ?? []).sort()))
      throw new Error("own: web.tsx " + key);
  }
  const seen = new Set();
  function visit(file) {
    if (file === "#finance/server" || file === join(dir, "server.ts"))
      throw new Error("own: server in web.tsx");
    if (seen.has(file)) return;
    seen.add(file);
    for (const child of graph.get(file) ?? []) visit(child);
  }
  visit(entry);
  for (const on of new Set([...(server.items ?? []), ...(server.cards ?? [])])) {
    if (!Object.hasOwn(details, on)) throw new Error("own: invalid target " + on);
    const routes = details[on].map((path) => path + "/[id]");
    if (!routes.some((route) => existsSync(join(web, "app/(app)", route, "page.tsx"))))
      throw new Error(`own: ${on} の詳細画面がありません（/${routes.join(" または /")}）`);
  }
}
export async function link(
  dir = resolve(root, process.env.OWN_DIR || "apps/web/own"),
  checkOnly = false,
  targetDir = output,
  delivery = false,
) {
  let client = "declare const web: {pages:{},cards:{}};";
  let source = "";
  let manifest;
  // Docker makes an empty folder for a mount that is not there.
  const used =
    delivery || Boolean(process.env.OWN_DIR) || (existsSync(dir) && readdirSync(dir).length > 0);
  const dist = join(targetDir, delivery ? "current" : "dist");
  mkdirSync(targetDir, { recursive: true });
  if (used) {
    if (
      lstatSync(dir).isSymbolicLink() ||
      realpathSync(dir) === output ||
      realpathSync(dir).startsWith(output + sep)
    )
      throw new Error("own: invalid directory");
    dir = realpathSync(dir);
    const graph = new Map();
    check(dir, dir, graph);
    for (const name of ["finance.json", "server.ts"])
      if (!lstatSync(join(dir, name)).isFile()) throw new Error(`own: ${name}`);
    const { build, buildBox } = await import("./build.mjs");
    checkWeb(dir, graph);
    if (delivery) {
      const prior = join(targetDir, "previous");
      if (!existsSync(dist) && existsSync(prior)) renameSync(prior, dist);
      for (const name of readdirSync(targetDir))
        if (/^build-[a-zA-Z0-9]{6}$/.test(name))
          rmSync(join(targetDir, name), { recursive: true, force: true });
    }
    const temporary = mkdtempSync(join(targetDir, "build-"));
    try {
      manifest = await build(dir, temporary);
      if (checkOnly) return;
      const { inspect } = await import("../../../../packages/db/scripts/own-version.mjs");
      inspect(temporary);
      if (!delivery) buildBox(join(temporary, "box.mjs"));
      const previous = join(targetDir, "previous");
      if (existsSync(previous) && !existsSync(dist)) renameSync(previous, dist);
      rmSync(previous, { recursive: true, force: true });
      if (existsSync(dist)) renameSync(dist, previous);
      try {
        renameSync(temporary, dist);
      } catch (error) {
        if (existsSync(previous)) renameSync(previous, dist);
        throw error;
      }
      rmSync(previous, { recursive: true, force: true });
      if (delivery) return manifest;
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
    let target = dir;
    if (!dir.startsWith(web + sep)) {
      target = join(targetDir, "source");
      rmSync(target, { recursive: true, force: true });
      cpSync(dir, target, { recursive: true });
    }
    const base = relative(targetDir, target).split(sep).join("/");
    const prefix = base.startsWith(".") ? base : "./" + base;
    if (existsSync(join(dir, "web.tsx")))
      client = `import type web from ${JSON.stringify(prefix + "/web")};`;
    source = `import type own from ${JSON.stringify(prefix + "/server")};`;
  }
  if (checkOnly) return;
  mkdirSync(targetDir, { recursive: true });
  if (!existsSync(dir) || dir.startsWith(web + sep))
    rmSync(join(targetDir, "source"), { recursive: true, force: true });
  if (!manifest) rmSync(dist, { recursive: true, force: true });
  for (const file of ["server.ts", "runtime.ts"]) rmSync(join(targetDir, file), { force: true });
  rmSync(join(targetDir, "web.tsx"), { force: true });
  writeFileSync(
    join(targetDir, "contract.ts"),
    `
import type {PageProps,CardProps} from "../lib/own/web"
import type {ComponentType} from "react"
${source}
${client}

export type Components={pages:Record<${used ? 'typeof own.pages[number]["path"]' : "never"},ComponentType<PageProps>>;cards:Record<${used ? 'typeof own.cards[number]["on"]' : "never"},ComponentType<CardProps>>}
declare const checked: typeof web
const components:Components=checked
type Exact<T,U> = Exclude<keyof T,keyof U> extends never ? true:false
export const exact:Exact<typeof web.pages,Components["pages"]> & Exact<typeof web.cards,Components["cards"]> = true
export {components}
${used ? 'declare module "../lib/own/server" {interface OwnItems {declared:typeof own.items}}' : ""}
`,
  );
  return manifest;
}
if (process.argv[1] === import.meta.filename) {
  try {
    const checkOnly = process.argv.includes("--check");
    if (process.argv.includes("--dist")) {
      await link("/source/own", false, "/own-dist", true);
      process.exit(0);
    }
    await link(undefined, checkOnly);
    if (checkOnly) {
      for (const sample of ["own", "own-employees"]) {
        const dir = join(web, "samples", sample);
        if (existsSync(dir)) await link(dir, true);
      }
    }
  } catch (error) {
    console.error(
      error.message.startsWith("own:")
        ? error.message.split("\n")[0]
        : "own: 宣言を確認してください",
    );
    process.exitCode = 1;
  }
}
