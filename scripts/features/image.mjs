import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

export function exportImage(cwd, image, arch, directory, env = process.env) {
  mkdirSync(directory, { recursive: true });
  const target = join(directory, image.replace(":", "-") + "-" + arch + ".tar");
  const temporary = target + "." + process.pid + ".tmp";
  try {
    execFileSync(
      "docker",
      [
        "buildx",
        "build",
        "--platform",
        "linux/" + arch,
        "--tag",
        image,
        "--output",
        "type=docker,compression=gzip,force-compression=true,dest=" + temporary,
        ".",
      ],
      { cwd, env, stdio: "inherit" },
    );
    renameSync(temporary, target);
    return target;
  } finally {
    rmSync(temporary, { force: true });
  }
}

if (process.argv[1] === import.meta.filename) {
  const requested = process.argv.slice(2);
  if (!requested.length || requested.some((name) => !/^[a-z]+$/.test(name)))
    throw new Error("Use npm run features:image -- <feature>");
  const name = [...new Set(requested)].sort().join("-");
  const dist = resolve(import.meta.dirname, "../../dist");
  const cwd = join(dist, "features", name);
  const { version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid release version");
  const image = "niho-finance-" + name + ":" + version;
  if (!readFileSync(join(cwd, "compose.yaml"), "utf8").includes('image: "' + image + '"'))
    throw new Error("Run npm run features:build -- " + name);
  for (const arch of ["amd64", "arm64"])
    console.log(exportImage(cwd, image, arch, join(dist, "images")));
}
