import { createHash } from "node:crypto";
import { chmod, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const out = resolve(root, "../../dist/install-check");
const hash = (value: string) => createHash("sha256").update(value).digest("base64");

export async function buildPage() {
  const template = (await readFile(join(root, "src/page.html"), "utf8")).replaceAll("\r\n", "\n");
  const bundle = await build({
    entryPoints: [join(root, "src/page.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    target: "es2022",
    legalComments: "none",
  });
  const script = bundle.outputFiles[0]!.text;
  const style = template.match(/<style>([\s\S]*?)<\/style>/)![1]!;
  const html = template
    .replace("SCRIPT_HASH", hash(script))
    .replace("STYLE_HASH", hash(style))
    .replace(/<script>\s*PAGE_SCRIPT;?\s*<\/script>/, () => "<script>" + script + "</script>");
  if (html.includes("PAGE_SCRIPT")) throw new Error("画面のスクリプトを埋め込めませんでした。");
  if (
    /(?:\b(?:src|href)\s*=|url\s*\(|\bimport\s*\(?|\bfrom\s+)\s*['"]?\s*https?:\/\//i.test(html)
  ) {
    throw new Error("外部参照が含まれています。");
  }
  return html;
}

async function writeFiles() {
  const html = await buildPage();
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await writeFile(join(out, "install-check.html"), html);
  await copyFile(join(root, "server/check-server.sh"), join(out, "check-server.sh"));
  await chmod(join(out, "check-server.sh"), 0o755);
  await copyFile(join(root, "README.md"), join(out, "README.md"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await writeFiles();
