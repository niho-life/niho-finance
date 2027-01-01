/**
 * `npm run parts:build`: writes `dist/parts/<name>/`, each a folder that runs, is tested and can be
 * changed and rebuilt without this repository (27-platform §7).
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BuildOptions } from "esbuild";
import { bundle, checkPure } from "./bundle.mjs";
import prettier from "prettier";
import type { Basis } from "../src/operation";
import { PARTS, type PartExport } from "./catalog";
import { collectSources, listFiles } from "./source-graph";

const packagesDir = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const root = resolve(packagesDir, "..");
const require = createRequire(import.meta.url);

/** Only for changing a part: what runs has no dependency. */
const TOOLS = ["@types/node", "esbuild", "typescript", "vitest"];
/**
 * Node modules a calculation may use. None reads a file, the network or the environment.
 */
const PURE_MODULES = new Set(["buffer", "crypto", "module", "stream", "string_decoder"]);
const manifestOf = (name: string) => {
  const path = join(root, "node_modules", name, "package.json");
  return JSON.parse(readFileSync(path, "utf8")) as {
    name: string;
    version: string;
    license?: string;
  };
};
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const markdownDate = (period: Basis) =>
  `| ${period.title} | ${period.from} | ${period.to ?? "定めなし"} |`;

function licenseText(name: string): string {
  const dir = join(root, "node_modules", name);
  const file = readdirSync(dir).find((entry) => /^(licen[cs]e|copying)/i.test(entry));
  if (!file) throw new Error(`${name} has no license file`);
  return readFileSync(join(dir, file), "utf8").trim();
}

async function exportPart({ part, tests, assets }: PartExport) {
  const out = join(root, "dist/parts", part.name);
  rmSync(out, { recursive: true, force: true });
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), content);
  };

  const home = `parts/src/${part.name}`;
  const testFiles = tests.flatMap(({ dir, only, exclude }) =>
    listFiles(join(packagesDir, dir)).filter(
      (path) =>
        path.endsWith(".test.ts") &&
        !exclude?.includes(relative(join(packagesDir, dir), path)) &&
        (!only || only.includes(relative(join(packagesDir, dir), path))),
    ),
  );
  const shipped = collectSources(
    packagesDir,
    ["index.ts", "cli.ts"].map((file) => join(packagesDir, home, file)),
  );
  for (const [path, content] of shipped.files) checkPure(path, content);
  const all = collectSources(packagesDir, [
    ...testFiles,
    ...["index.ts", "cli.ts"].map((file) => join(packagesDir, home, file)),
  ]);
  for (const [path, content] of all.files)
    write(
      `source/${path}`,
      path.endsWith(".json")
        ? content
        : await prettier.format(content, {
            parser: "typescript",
            printWidth: 100,
            trailingComma: "all",
          }),
    );
  for (const asset of assets) {
    const from = join(packagesDir, asset);
    if (!existsSync(from)) continue;
    cpSync(from, join(out, "source", asset), {
      recursive: true,
      filter: (path) => !path.endsWith(".ts"),
      force: false,
    });
  }

  const compilerOptions = {
    target: "ES2022",
    lib: ["ES2022"],
    module: "ESNext",
    moduleResolution: "Bundler",
    resolveJsonModule: true,
    isolatedModules: true,
    verbatimModuleSyntax: true,
    strict: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: true,
    types: ["node"],
  };
  write(
    "tsconfig.json",
    json({ compilerOptions: { ...compilerOptions, noEmit: true }, include: ["source"] }),
  );
  write(
    "tsconfig.types.json",
    json({
      compilerOptions: {
        ...compilerOptions,
        declaration: true,
        emitDeclarationOnly: true,
        rootDir: "source",
        outDir: "types",
      },
      files: [`source/${home}/index.ts`],
    }),
  );
  const options: BuildOptions = {
    entryPoints: { index: `source/${home}/index.ts`, cli: `source/${home}/cli.ts` },
    outdir: ".",
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    legalComments: "none",
    preserveSymlinks: true,
    // iconv-lite is CommonJS: inside a module it needs a `require` of its own.
    ...(shipped.externals.has("iconv-lite")
      ? {
          banner: {
            js: 'import { createRequire as createPartRequire } from "node:module"; const require = createPartRequire(import.meta.url);',
          },
        }
      : {}),
  };
  write(
    "package.json",
    json({
      name: `@niho-finance/${part.name}`,
      version: part.version,
      private: true,
      description: part.title,
      license: "SEE LICENSE IN LICENSE",
      type: "module",
      engines: { node: ">=22.12" },
      exports: {
        ".": { types: `./types/${home}/index.d.ts`, default: "./index.js" },
        "./package.json": "./package.json",
      },
      bin: { [`niho-${part.name}`]: "./cli.js" },
      scripts: {
        build: "node build.mjs && tsc -p tsconfig.types.json",
        typecheck: "tsc -p tsconfig.json",
        test: "vitest run",
        examples: "node examples/check.js",
      },
      devDependencies: Object.fromEntries(
        [...new Set([...TOOLS, ...all.externals])]
          .sort()
          .map((name) => [name, manifestOf(name).version]),
      ),
    }),
  );
  // npm 10, the one Node 22 ships, cannot resolve vitest's optional peer dependencies.
  write(".npmrc", "legacy-peer-deps=true\n");
  // The bundle names the packages by path: the same path as in the buyer's own rebuild.
  const modules = join(out, "node_modules");
  symlinkSync(join(root, "node_modules"), modules);
  const built = await bundle({ ...options, absWorkingDir: out }).finally(() => unlinkSync(modules));
  for (const file of built.outputFiles) writeFileSync(file.path, file.contents);
  const bundled = new Set<string>();
  for (const [path, input] of Object.entries(built.metafile.inputs)) {
    const [, name] = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path) ?? [];
    if (name) bundled.add(name);
    for (const { path: module, external } of input.imports)
      if (external && !PURE_MODULES.has(module.replace(/^node:/, "")))
        throw new Error(`${path} uses ${module}`);
  }
  cpSync(join(packagesDir, "parts/scripts/bundle.mjs"), join(out, "bundle.mjs"));
  write(
    "build.mjs",
    `// source/ を直したら npm run build で index.js・cli.js・types/ を作り直す.
import { writeFileSync } from "node:fs";
import { bundle } from "./bundle.mjs";

const result = await bundle(${JSON.stringify(options, null, 2)});
for (const file of result.outputFiles) writeFileSync(file.path, file.contents);
`,
  );
  execFileSync(
    process.execPath,
    [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.types.json"],
    {
      cwd: out,
      stdio: "inherit",
    },
  );

  const docs = join(packagesDir, "parts/parts", part.name);
  if (!readFileSync(join(docs, "CHANGELOG.md"), "utf8").includes(`\n## ${part.version}（`))
    throw new Error(`${part.name}: CHANGELOG.md has no entry for ${part.version}`);
  write(
    "README.md",
    readFileSync(join(docs, "README.md"), "utf8")
      .replace("{{version}}", part.version)
      .replace(
        "{{operations}}",
        ["| 操作 | 内容 |", "| --- | --- |"]
          .concat(part.operations.map((row) => `| \`${row.name}\` | ${row.title} |`))
          .join("\n"),
      )
      .replace(
        "{{periods}}",
        ["| 表 | 始まり | 終わり |", "| --- | --- | --- |"]
          .concat(part.periods.map(markdownDate))
          .join("\n"),
      ),
  );
  cpSync(join(docs, "CHANGELOG.md"), join(out, "CHANGELOG.md"));
  cpSync(join(docs, "examples"), join(out, "examples"), { recursive: true });
  cpSync(join(packagesDir, "parts/parts/check-examples.js"), join(out, "examples/check.js"));
  cpSync(join(root, "LICENSE"), join(out, "LICENSE"));
  write(
    "THIRD_PARTY_NOTICES.txt",
    bundled.size
      ? [...bundled]
          .sort()
          .map((name) => {
            const { version, license } = manifestOf(name);
            return `${name} ${version} (${license ?? "see below"})\n\n${licenseText(name)}\n`;
          })
          .join(`\n${"-".repeat(72)}\n\n`)
      : "index.js and cli.js contain no third-party code.\n",
  );
  const files = listFiles(out).length;
  console.log(`${part.name} ${part.version}: ${all.files.size} sources, ${files} files`);
}

const [only] = process.argv.slice(2);
const parts = only ? PARTS.filter(({ part }) => part.name === only) : PARTS;
if (!parts.length) throw new Error(`No part is named ${only}`);
for (const part of parts) await exportPart(part);
