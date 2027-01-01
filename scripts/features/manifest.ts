import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { root } from "./entries.ts";
import { dependency, pruneLock, type Packages, type Package } from "./lock.ts";
import { visitImports } from "./graph.ts";

type Manifest = Package & {
  scripts: Record<string, string>;
  workspaces?: string[];
  description?: string;
};
const json = (file: string): unknown => JSON.parse(readFileSync(join(root, file), "utf8"));

export function manifests(files: string[], workspaces: string[], rewritten: Map<string, string>) {
  const lock = json("package-lock.json") as { packages: Packages; lockfileVersion: number };
  const packages: Packages = {};
  const output = new Map<string, Manifest>();
  for (const dir of ["", ...workspaces]) {
    const path = join(dir, "package.json");
    const manifest = json(path) as Manifest;
    const used = new Set<string>();
    for (const file of files) {
      if (
        (dir ? !file.startsWith(dir + "/") : /^(apps|packages)\//.test(file)) ||
        !/\.[cm]?[jt]sx?$/.test(file)
      )
        continue;
      const source = ts.createSourceFile(
        file,
        rewritten.get(file) ?? readFileSync(join(root, file), "utf8"),
        ts.ScriptTarget.Latest,
      );
      visitImports(
        source,
        (specifier) => {
          used.add(
            specifier
              .split("/")
              .slice(0, specifier.startsWith("@") ? 2 : 1)
              .join("/"),
          );
        },
        { all: true },
      );
    }
    if (dir === "apps/web" && used.has("@google-cloud/storage")) {
      manifest.dependencies!["@google-cloud/storage"] =
        lock.packages["node_modules/@google-cloud/storage"]!.version!;
    }
    if (dir === "apps/web")
      for (const name of [
        "next",
        "react",
        "react-dom",
        "tailwindcss",
        "@tailwindcss/postcss",
        "postcss",
        "sharp",
        "@types/react",
        "@types/react-dom",
      ])
        used.add(name);
    if (dir === "packages/db")
      for (const name of ["prisma", "@prisma/client", "tsx", "@types/pg"]) used.add(name);
    if (dir === "apps/api") used.add("tsx");
    if (!dir) {
      manifest.workspaces = workspaces;
      manifest.description = "NIHO finance";
      manifest.scripts = {
        postinstall: manifest.scripts.postinstall!,
        "own:link": manifest.scripts["own:link"]!,
        "own:check": manifest.scripts["own:check"]!,
        "own:migrate": manifest.scripts["own:migrate"]!,
        "db:generate": manifest.scripts["db:generate"]!,
        "db:migrate": manifest.scripts["db:migrate"]!,
        "db:restore": manifest.scripts["db:restore"]!,
        "db:seed": manifest.scripts["db:seed"]!,
        "test:db": manifest.scripts["test:db"]!,
        "test:unit": manifest.scripts["test:unit"]!,
        typecheck: manifest.scripts.typecheck!,
        lint:
          [
            "apps/api",
            "apps/web",
            ...workspaces.filter((dir) => dir.startsWith("packages/")),
            "scripts eslint.config.mjs",
          ]
            .map((dir) => "eslint " + dir)
            .join(" && ") + " && prettier --check .",
        dev: "npm -C apps/web run dev",
        "dev:api": manifest.scripts["dev:api"]!,
        build: "npm -C apps/web run build && npm -C apps/api run build",
        start: "npm -C apps/web run start",
      };
      for (const name of [
        "@types/node",
        "eslint",
        "@next/eslint-plugin-next",
        "prettier",
        "typescript",
        "vitest",
        "jsdom",
      ])
        used.add(name);
    } else {
      for (const name of Object.keys(manifest.scripts)) {
        if (
          ![
            "typecheck",
            "test:unit",
            "test:db",
            "generate",
            "migrate:deploy",
            "seed",
            "restore",
            "dev",
            "build",
            "start",
            "predev",
            "prebuild",
            "postbuild",
            "pretypecheck",
            "pretest:unit",
          ].includes(name)
        )
          delete manifest.scripts[name];
      }
      if (!files.some((file) => file.startsWith(dir + "/") && /(?<!\.db)\.test\.tsx?$/.test(file)))
        delete manifest.scripts["test:unit"];
    }
    for (const field of ["dependencies", "devDependencies"] as const) {
      const deps = manifest[field];
      if (!deps) continue;
      for (const name of Object.keys(deps)) {
        if (!used.has(name) && !(name.startsWith("@types/") && used.has(name.slice(7)))) {
          delete deps[name];
          continue;
        }
        const key = dependency(lock.packages, dir, name);
        if (!key) throw new Error("Missing " + name);
        const entry = lock.packages[key]!;
        if (!entry.link) deps[name] = entry.version!;
      }
      if (!Object.keys(deps).length) delete manifest[field];
    }
    output.set(path, manifest);
    const item = { ...lock.packages[dir]! };
    for (const field of ["dependencies", "devDependencies"] as const) {
      if (manifest[field]) item[field] = manifest[field];
      else delete item[field];
    }
    if (!dir) Object.assign(item, { workspaces });
    packages[dir] = item;
  }
  return { output, lock: { ...lock, packages: pruneLock(lock.packages, packages) } };
}
