import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  cpSync,
  rmSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { visitImports } from "../../../../scripts/features/graph.ts";

const web = resolve(import.meta.dirname, "../..");
const root = resolve(web, "../..");
const output = join(web, ".own");
const allowed = new Set(["#finance/server", "#finance/web", "react", "zod"]);

function check(dir, folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (entry.isSymbolicLink() || ["node_modules", "package.json"].includes(entry.name))
      throw new Error(`own: ${relative(dir, file)}`);
    if (entry.isDirectory()) {
      check(dir, file);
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
    visitImports(
      source,
      (specifier) => {
        if (allowed.has(specifier)) return;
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
          )
            return;
        }
        throw new Error(`own: ${relative(dir, file)}: ${specifier}`);
      },
      { base: dir, all: true },
    );
  }
}

export function link(
  dir = resolve(root, process.env.OWN_DIR || "apps/web/own"),
  checkOnly = false,
  targetDir = output,
) {
  let source = "export default { api: [] };\n";
  if (existsSync(dir) || process.env.OWN_DIR) {
    if (
      lstatSync(dir).isSymbolicLink() ||
      realpathSync(dir) === output ||
      realpathSync(dir).startsWith(output + sep)
    )
      throw new Error("own: invalid directory");
    dir = realpathSync(dir);
    check(dir, dir);
    for (const name of ["finance.json", "server.ts"])
      if (!lstatSync(join(dir, name)).isFile()) throw new Error(`own: ${name}`);
    if (checkOnly) return;
    let target = dir;
    if (!dir.startsWith(web + sep)) {
      target = join(targetDir, "source");
      rmSync(target, { recursive: true, force: true });
      cpSync(dir, target, { recursive: true });
    }
    const base = relative(targetDir, target).split(sep).join("/");
    const prefix = base.startsWith(".") ? base : "./" + base;
    source = `export { default } from ${JSON.stringify(prefix + "/server")};\nexport { default as manifest } from ${JSON.stringify(prefix + "/finance.json")};\n`;
  }
  if (checkOnly) return;
  mkdirSync(targetDir, { recursive: true });
  if (!existsSync(dir) || dir.startsWith(web + sep))
    rmSync(join(targetDir, "source"), { recursive: true, force: true });
  writeFileSync(join(targetDir, "server.ts"), source);
}
if (process.argv[1] === import.meta.filename) {
  const checkOnly = process.argv.includes("--check");
  link(undefined, checkOnly);
  if (checkOnly) {
    for (const sample of ["own", "own-employees"]) {
      const dir = join(web, "samples", sample);
      if (existsSync(dir)) link(dir, true);
    }
  }
}
