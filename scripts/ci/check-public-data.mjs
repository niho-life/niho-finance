import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { relative } from "node:path";

const allowFile = "scripts/ci/public-data-allowlist.json";
const allow = new Set(
  JSON.parse(readFileSync(allowFile, "utf8")).flatMap(({ paths, rule, sha256 }) =>
    paths.map((path) => JSON.stringify([path, rule, sha256])),
  ),
);
const customHostHashes = new Set(
  (process.env.NIHO_FINANCE_PRODUCTION_HOST_SHA256 ?? "").toLowerCase().split(/[,\s]+/),
);
const nihoFinanceHost = /^(?:niho-)?finance\.niho(?:-life)?\./u;
const patterns = [
  ["invoice-registration", /(?<![0-9A-Za-z])T\d{13}(?![0-9A-Za-z])/gu],
  ["corporate-number", /(?<![0-9A-Za-z])\d{13}(?![0-9A-Za-z])/gu],
  ["stripe-account", /(?<![0-9A-Za-z_])acct_[0-9A-Za-z][0-9A-Za-z_]+/gu],
  ["production-url", /https?:\/\/([0-9a-z][0-9a-z.-]*)/giu],
];

function check(path, line, rule, value) {
  const sha256 = createHash("sha256").update(value).digest("hex");
  if (allow.has(JSON.stringify([path, rule, sha256]))) return;
  console.error(`${path}:${line}: ${rule}（検出値は非表示）`);
  process.exitCode = 1;
}

const files = new Set(
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean),
);
for (const path of files) {
  const buf = readFileSync(path);
  if (buf.includes(0)) continue;
  buf
    .toString("utf8")
    .split("\n")
    .forEach((line, index) => {
      for (const [rule, pattern] of patterns) {
        for (const match of line.normalize("NFKC").matchAll(pattern)) {
          const [value, host] = match;
          if (rule === "production-url") {
            const hostname = host.toLowerCase().replace(/\.$/u, "");
            const hostHash = createHash("sha256").update(hostname).digest("hex");
            if (
              !nihoFinanceHost.test(hostname) &&
              !hostname.endsWith(".run.app") &&
              !customHostHashes.has(hostHash)
            )
              continue;
          }
          check(path, index + 1, rule, value);
        }
      }
    });
}

const [report, scanRoot = "/repo"] = process.argv.slice(2);
if (report) {
  const findings = JSON.parse(readFileSync(report, "utf8")) ?? [];
  for (const hit of findings) {
    const path = hit.File.startsWith("/") ? relative(scanRoot, hit.File) : hit.File;
    if (!files.has(path)) throw new Error("秘密の検査結果に追跡外のファイルが含まれています。");
    const lines = readFileSync(path, "utf8")
      .split("\n")
      .slice(hit.StartLine - 1, hit.EndLine);
    check(path, hit.StartLine, `gitleaks:${hit.RuleID}`, lines.join("\n"));
  }
}
