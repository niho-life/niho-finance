/**
 * `npm run parts:verify`: copies each folder of `dist/parts/` out of the repository and checks that
 * it runs there without any package, passes its tests, and builds the same files again.
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PARTS } from "./catalog";

const dist = fileURLToPath(new URL("../../../dist/parts/", import.meta.url));
const [only] = process.argv.slice(2);

for (const { part } of PARTS.filter((row) => !only || row.part.name === only)) {
  const dir = mkdtempSync(join(tmpdir(), `niho-part-${part.name}-`));
  const run = (command: string, ...args: string[]) =>
    execFileSync(command, args, { cwd: dir, stdio: ["ignore", "inherit", "inherit"] });
  try {
    cpSync(join(dist, part.name), dir, { recursive: true });
    run(process.execPath, "examples/check.js");
    for (const { name } of part.operations) {
      const folder = join(dir, "samples", name);
      mkdirSync(folder, { recursive: true });
      cpSync(join(dir, "examples", name + ".json"), join(folder, "example.json"));
    }
    run(process.execPath, "compare.js", dir, "samples");
    rmSync(join(dir, "samples"), { recursive: true });
    run("npm", "install", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error");
    run("npm", "run", "typecheck");
    run("npm", "test");
    run("npm", "run", "build");
    for (const file of ["index.js", "cli.js"]) {
      if (!readFileSync(join(dir, file)).equals(readFileSync(join(dist, part.name, file))))
        throw new Error(`${part.name}: a rebuild changes ${file}`);
    }
    console.log(`${part.name}: ok`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
