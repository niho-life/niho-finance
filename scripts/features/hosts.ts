import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { root } from "./entries.ts";

const local =
  /^(?:localhost|127\.0\.0\.1|jobs\.internal|example\.invalid|example\.com|hooks\.example\.co\.jp|www\.w3\.org)$/;
const niho = /(?:^|\.)(?:niho|niho[-_][^.]+)\./i;

export function externalHosts(source: string) {
  const hosts = new Set<string>();
  const text = source
    .replace(/^\s*(?:\/\/|\*)[^\n]*/gm, "")
    .toLowerCase()
    .replaceAll("\\/", "/")
    .replaceAll("\\.", ".");
  // Match URL authorities and standalone host literals, including service suffixes.
  for (const match of text.matchAll(
    /(?:[a-z][a-z0-9+.-]*:|["\x27\x60])\/\/(?:[^/\s"'@]+@)?([a-z0-9.-]+|\[[a-f0-9:]+\])|["'\x60]\.?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?=[:/"'\x60])/g,
  )) {
    const host = (match[1] ?? match[2]!).replace(/\.$/, "");
    if (local.test(host)) continue;
    if (
      !match[1] &&
      !/\.(?:com|net|org|jp|dev|io|app|cloud|co|ai|life|info|biz|me|uk|us|gov|edu|xyz|online|site|tech|example|test)$/.test(
        host,
      )
    )
      continue;
    hosts.add(host);
  }
  return hosts;
}

export function checkHosts() {
  const read = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");
  const allowed = new Set<string>();
  for (const line of read("hosts.txt").trim().split("\n")) {
    const [host, feature, when] = line.split(/\s+/);
    if (!host || !feature || !when || allowed.has(host) || niho.test(host))
      throw new Error("Invalid hosts.txt entry: " + line);
    allowed.add(host);
  }
  const unused = new Set(allowed);
  // The SDK supplies the authority for signed PUT and GET URLs.
  if (readFileSync(join(root, "packages/storage/src/gcs.ts"), "utf8").includes("getSignedUrl"))
    unused.delete("storage.googleapis.com");
  const files = ts.sys.readDirectory(
    root,
    [".ts", ".tsx", ".js", ".mjs", ".cjs", ".css", ".html", ".svg"],
    [
      "**/node_modules",
      "**/dist",
      "**/.next",
      "**/generated",
      "**/test",
      "**/tests",
      "**/fixtures",
      "**/*.test.*",
      "**/*.spec.*",
      "**/__tests__",
      "**/*.d.ts",
      "**/.own",
      "apps/web/scripts/smoke*.ts",
      "apps/web/scripts/feature-entrances.ts",
      "apps/web/scripts/company-rehearsal-worker.ts",
      "packages/payroll/scripts",
    ],
    ["apps/**/*", "packages/**/*"],
  );
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const host of externalHosts(source)) {
      if (!allowed.has(host))
        throw new Error("Unexpected host " + host + " in " + relative(root, file));
      unused.delete(host);
    }
  }
  if (unused.size) throw new Error("Unused hosts: " + [...unused].join(", "));

  const docker = read("template/Dockerfile");
  const compose = read("template/compose.yaml");
  if (
    !/^ENV NEXT_TELEMETRY_DISABLED=1 npm_config_update_notifier=false CHECKPOINT_DISABLE=1$/m.test(
      docker,
    ) ||
    !/^ENV CHECKPOINT_DISABLE=1$/m.test(docker) ||
    !compose.includes('  NEXT_TELEMETRY_DISABLED: "1"') ||
    !compose.includes('  CHECKPOINT_DISABLE: "1"')
  )
    throw new Error("Disable telemetry during build, migration and runtime");
}
