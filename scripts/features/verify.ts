import { execFileSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { dist } from "./build.ts";
import { root, selectedFeatures } from "./entries.ts";
import type { Packages } from "./lock.ts";

const args = process.argv.slice(2);
const offline = args.includes("--offline-modules");
const docker = args.includes("--docker");
const requested = args.filter((arg) => arg !== "--offline-modules" && arg !== "--docker");
if (docker && requested.length !== 1) throw new Error("Use --docker with one feature");
selectedFeatures(requested);
const name = [...new Set(requested)].sort().join("-");
const dir = mkdtempSync(join(tmpdir(), "finance-feature-"));
const run = (...args: string[]) =>
  execFileSync("npm", args, {
    cwd: dir,
    stdio: "inherit",
    env: {
      ...process.env,
      NEXT_TELEMETRY_DISABLED: "1",
      npm_config_offline: offline ? "true" : process.env.npm_config_offline,
    },
  });
try {
  cpSync(join(dist, name), dir, { recursive: true });
  if (offline) {
    const { packages } = JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8")) as {
      packages: Packages;
    };
    const paths = Object.keys(packages);
    for (const workspace of ["", ...packages[""]!.workspaces!]) {
      const source = join(root, workspace, "node_modules");
      if (!existsSync(source)) continue;
      cpSync(source, join(dir, workspace, "node_modules"), {
        recursive: true,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter: (file) =>
          !packages[relative(root, file)]?.link &&
          !file.includes("/node_modules/@niho-finance/") &&
          !file.endsWith("/node_modules/web") &&
          !file.endsWith("/.package-lock.json"),
      });
    }
    for (const path of paths) {
      const item = packages[path]!;
      if (!item.link) continue;
      const link = join(dir, path);
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(relative(dirname(link), join(dir, item.resolved!)), link);
    }
    const engines = join(root, "node_modules/@prisma/engines");
    const engine = readdirSync(engines).find((name) => name.startsWith("schema-engine-"));
    if (engine) process.env.PRISMA_SCHEMA_ENGINE_BINARY = join(engines, engine);
    run("run", "postinstall");
  } else run("ci", "--no-audit", "--no-fund");
  for (const script of ["typecheck", "lint", "test:unit"]) run("run", script);
  // Turbopack refuses the linked modules of the offline check. Everything else builds like production.
  const buildWeb = () =>
    run("-C", "apps/web", "run", "build", ...(offline ? ["--", "--webpack"] : []));
  buildWeb();
  run("-C", "apps/api", "run", "build");
  if (name === "attendance") {
    cpSync(join(dir, "apps/web/samples/own-employees"), join(dir, "apps/web/own"), {
      recursive: true,
    });
    run("run", "own:check");
    for (const script of ["typecheck", "test:unit"]) run("-C", "apps/web", "run", script);
    buildWeb();
  }
  if (docker) {
    const project = join(dir, "compose");
    cpSync(join(dist, name), project, { recursive: true });
    execFileSync(
      process.execPath,
      [
        "--import",
        createRequire(join(root, "package.json")).resolve("tsx"),
        join(import.meta.dirname, "docker.mjs"),
        name,
      ],
      {
        cwd: project,
        stdio: "inherit",
      },
    );
  }
} finally {
  rmSync(dir, { force: true, recursive: true });
}
