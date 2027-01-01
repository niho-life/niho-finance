import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { listFiles } from "../../packages/parts/scripts/source-graph.ts";
import { licenseText, manifestOf } from "../../packages/parts/scripts/notices.ts";
import { root, selectedFeatures } from "./entries.ts";
import { manifests } from "./manifest.ts";
import { sources } from "./sources.ts";

export const inventory = join(import.meta.dirname, "attendance.files.txt");
export const dist = join(root, "dist/features");
const forbidden =
  /\b(?:projects\/|project[_ -]?id[=: ]+|gcp_project[=: ]+)niho[-\w]*\b|\bniho\.(?:jp|co\.jp|com|net|io|app|dev|cloud|tokyo|life)\b|\bniho-(?:finance-)?(?:dev|prod|prd|stg|core|internal|private|infra|ops|service|stage|production|test|sandbox|[0-9]{4,})\b|\bniho-[\w-]+(?:\.run\.app|\.iam\.gserviceaccount\.com)|github\.com[/:][^/\s]+\/niho-finance\b|NIHO株式会社|株式会社NIHO|\bniho-life\b/iu;
export function inspect(file: string, content: string) {
  if (
    !/^packages\/db\/prisma\/(?:schema\.prisma|migrations\/.*\.sql)$/.test(file) &&
    /NIHO\s*アプリ/iu.test(content)
  )
    throw new Error("Forbidden reference: " + file);
  if (forbidden.test(file) || forbidden.test(content))
    throw new Error("Forbidden reference: " + file);
}

export function prepare(requested: string[]) {
  const features = selectedFeatures(requested);
  const name = [...new Set(requested)].sort().join("-");
  const { files, workspaces, rewritten } = sources(features);
  const { output, lock } = manifests(files, workspaces, rewritten);
  const paths = [...files, ...output.keys(), "package-lock.json", "THIRD_PARTY_NOTICES.txt"].sort();
  return { name, features, files, rewritten, output, lock, inventory: paths.join("\n") + "\n" };
}

export function build(requested: string[]) {
  const plan = prepare(requested);
  mkdirSync(dist, { recursive: true });
  const dir = mkdtempSync(join(dist, ".build-"));
  const write = (file: string, content: string) => {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  };
  const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
  try {
    for (const file of plan.files) {
      const path = join(root, file);
      if (plan.rewritten.has(file)) write(file, plan.rewritten.get(file)!);
      else {
        const target = join(dir, file);
        mkdirSync(dirname(target), { recursive: true });
        cpSync(path, target);
      }
    }
    for (const [file, manifest] of plan.output) write(file, json(manifest));
    write("package-lock.json", json(plan.lock));
    const external = Object.entries(plan.lock.packages).filter(
      ([path, item]) => path.includes("node_modules/") && !item.link,
    );
    const notices = external.map(([path, item]) => {
      const folder = join(root, path);
      const name = path.split("node_modules/").at(-1)!;
      const heading = name + " " + item.version + " (" + (item.license ?? "see below") + ")";
      if (!existsSync(folder)) return heading + "\n";
      const manifest = manifestOf(folder);
      if (manifest.version !== item.version) throw new Error("Installed version differs: " + path);
      return heading + "\n\n" + licenseText(folder, manifest.license) + "\n";
    });
    write("THIRD_PARTY_NOTICES.txt", notices.join("\n"));
    let lines = 0;
    for (const file of listFiles(dir)) {
      const data = readFileSync(file);
      const content = data.includes(0) ? "" : data.toString("utf8");
      inspect(file.slice(dir.length + 1), content);
      if (content) lines += content.split("\n").length - Number(content.endsWith("\n"));
    }
    const target = join(dist, plan.name);
    rmSync(target, { force: true, recursive: true });
    renameSync(dir, target);
    if (plan.name === "attendance") writeFileSync(inventory, plan.inventory);
    console.log(
      plan.name,
      plan.inventory.trim().split("\n").length,
      "files",
      lines,
      "lines",
      external.length,
      "external packages",
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
if (process.argv[1] === import.meta.filename) build(process.argv.slice(2));
