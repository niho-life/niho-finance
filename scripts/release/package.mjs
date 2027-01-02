import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  encode,
  files,
  hash,
  registry,
  requireThat,
  sha,
  version,
} from "../features/template/update/format.mjs";
import { unpack } from "../features/template/update/verify.mjs";

export const sets = readFileSync(join(import.meta.dirname, "sets.txt"), "utf8")
  .trim()
  .split("\n");
export const base = [
  "node:22-bookworm-slim",
  "postgres:16",
  "caddy:2",
  "cloudflare/cloudflared:2026.12.2",
];
const docker = (...args) => execFileSync("docker", args, { encoding: "utf8" });
function pin(ref, arch) {
  const index = JSON.parse(docker("buildx", "imagetools", "inspect", "--raw", ref));
  const matches = index.manifests.filter(
    (m) => m.platform?.os === "linux" && m.platform.architecture === arch,
  );
  requireThat(matches.length === 1 && /^sha256:[a-f0-9]{64}$/.test(matches[0].digest));
  const name = registry + "-" + ref.split(":")[0].split("/").at(-1);
  const metadata = process.env.RUNNER_TEMP + "/base.json";
  execFileSync(
    "docker",
    [
      "buildx",
      "build",
      "--platform",
      "linux/" + arch,
      "--provenance=false",
      "--metadata-file",
      metadata,
      "--output",
      "type=image,name=" + name + ",push-by-digest=true,name-canonical=true,push=true",
      "-",
    ],
    { input: "FROM " + ref.split(":")[0] + "@" + matches[0].digest + "\n" },
  );
  return name + "@" + JSON.parse(readFileSync(metadata))["containerimage.digest"];
}
export function managedCompose(source, set, image, pins) {
  const config = "$" + "{NIHO_CONFIG}";
  let yaml = source
    .replace(/^ {4}build:\n {6}context: \.\n/m, "")
    .replace(
      "NIHO_FINANCE_BACKUP_STATUS_DIR: /storage/status",
      'NIHO_FINANCE_BACKUP_STATUS_DIR: /storage/status\n      NIHO_FINANCE_MANAGED_UPDATE: "1"',
    )
    .replace(
      /image: "niho-finance-[^"]+"/g,
      'image: "' + registry + "-" + set + "@sha256:" + image + '"',
    )
    .replace(/\.\/(backup\.sh|Caddyfile|setup\.mjs):/g, config + "/$1:");
  for (const [ref, pinned] of Object.entries(pins))
    yaml = yaml.replaceAll("image: " + ref, 'image: "' + pinned + '"');
  requireThat(!yaml.includes("context: ."));
  return yaml;
}
export function pack(set, arch, image, dir, pins) {
  const src = "dist/features/" + set;
  const release = JSON.parse(readFileSync(src + "/package.json")).version;
  requireThat(
    sets.includes(set) && hash(image) && version(release) && ["amd64", "arm64"].includes(arch),
  );
  mkdirSync(dir, { recursive: true });
  for (const file of files) {
    const data = readFileSync(src + "/" + file);
    writeFileSync(
      dir + "/" + file,
      file === "compose.yaml" ? managedCompose(data.toString(), set, image, pins) : data,
    );
  }
  const bytes = execFileSync("tar", ["--format=ustar", "-cf", "-", ...files], { cwd: dir });
  const bundle = { image, sha256: sha(bytes), size: bytes.length };
  unpack(bytes, { bundle }, set);
  writeFileSync(dir + "/config.tar", bytes);
  writeFileSync(dir + "/build.json", encode({ set, arch, version: release, bundle }));
  return bundle;
}
if (process.argv[1] === import.meta.filename) {
  const [set, arch] = process.argv.slice(2);
  requireThat(arch === (process.arch === "x64" ? "amd64" : process.arch));
  if (set === "base") {
    const pins = Object.fromEntries(base.map((ref) => [ref, pin(ref, arch)]));
    writeFileSync("pins.json", encode(pins));
    process.exit(0);
  }
  requireThat(sets.includes(set));
  const name = registry + "-" + set;
  const metadata = process.env.RUNNER_TEMP + "/image.json";
  execFileSync(
    "docker",
    [
      "buildx",
      "build",
      "--platform",
      "linux/" + arch,
      "--sbom=true",
      "--provenance=mode=max",
      "--metadata-file",
      metadata,
      "--output",
      "type=image,name=" + name + ",push-by-digest=true,name-canonical=true,push=true",
      "dist/features/" + set,
    ],
    { stdio: "inherit" },
  );
  const digest = JSON.parse(readFileSync(metadata))["containerimage.digest"];
  const pins = JSON.parse(readFileSync("pins.json"));
  pack(set, arch, digest.slice(7), "bundle", pins);
  writeFileSync(process.env.GITHUB_OUTPUT, "image=" + name + "\ndigest=" + digest + "\n", {
    flag: "a",
  });
}
