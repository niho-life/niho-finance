import { readFileSync } from "node:fs";

/*
 * `npm audit` reads the shared advisory database, which can lag behind the advisories Next.js
 * publishes in its own repository. Fail when one of those has a fix newer than the locked version.
 */
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const installed = lock.packages["node_modules/next"].version;
const { GITHUB_TOKEN, GITHUB_API_URL = "https://api.github.com" } = process.env;

// The ranges are written by hand ("< 16.2.5", "V - V", "16.3.?"): compare the numbers only.
const versions = (text) =>
  [...(text ?? "").matchAll(/(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-[\w.]+)?/gu)].map((match) =>
    [1, 2, 3].map((part) => Number(match[part] ?? 0)),
  );
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const [current] = versions(installed);

/** The fix to move to, when `current` is at or after the first affected version and before it. */
function missingFix({ vulnerable_version_range: range, patched_versions: patched }) {
  const fixes = versions(patched).sort(compare);
  const major = fixes.filter((fix) => fix[0] === current[0]);
  // One advisory can be fixed in several lines ("16.4.8, 16.5.4"): ours first, then the next one up.
  const fix =
    major.find((candidate) => candidate[1] === current[1]) ??
    (major.length ? major : fixes).find((candidate) => compare(candidate, current) > 0);
  if (!fix || compare(current, fix) >= 0) return undefined;
  const starts = /^\s*</u.test(range) ? [[0, 0, 0]] : versions(range);
  return starts.some((start) => compare(start, current) <= 0) ? fix.join(".") : undefined;
}

const missing = [];
let page = `${GITHUB_API_URL}/repos/vercel/next.js/security-advisories?state=published&per_page=100`;
while (page) {
  const response = await fetch(page, {
    headers: {
      Accept: "application/vnd.github+json",
      ...(GITHUB_TOKEN ? { Authorization: `Bearer ${GITHUB_TOKEN}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Next.js の告知を確認できません (HTTP ${response.status})。`);
  for (const advisory of await response.json()) {
    if (advisory.withdrawn_at) continue;
    for (const item of advisory.vulnerabilities) {
      const fix = item.package?.name === "next" && missingFix(item);
      if (fix) missing.push(`${advisory.ghsa_id} (${advisory.severity}): ${fix} 以上`);
    }
  }
  page = /<([^>]+)>; rel="next"/u.exec(response.headers.get("link") ?? "")?.[1];
}

if (missing.length) {
  console.error(`next ${installed} を更新してください。\n${missing.join("\n")}`);
  process.exit(1);
}
console.log(`next ${installed} に、公開済みの修正の漏れはありません。`);
