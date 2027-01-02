import { readFileSync } from "node:fs";

const { merge_group: group, pull_request: pr } = JSON.parse(
  readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"),
);
if (group) {
  if (group.base_ref !== "refs/heads/main") {
    throw new Error(`マージキューの行き先が main ではありません: ${group.base_ref}`);
  }
  console.log("マージキューの行き先が main であることを確認しました。");
  process.exit(0);
}

const { GITHUB_REPOSITORY, GITHUB_TOKEN, GITHUB_API_URL = "https://api.github.com" } = process.env;
const owner = GITHUB_REPOSITORY.split("/")[0];
const main = "main";
let base = pr.base.ref;
const seen = new Set([pr.head.ref]);

while (base !== main) {
  if (seen.has(base)) throw new Error("PR の土台が循環しています。base を main に変えてください。");
  seen.add(base);
  const endpoint = new URL(`/repos/${GITHUB_REPOSITORY}/pulls`, GITHUB_API_URL);
  endpoint.search = new URLSearchParams({
    head: `${owner}:${base}`,
    state: "all",
    sort: "created",
    direction: "desc",
    per_page: "100",
  });
  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`土台の PR を確認できません (HTTP ${response.status})。`);
  const parents = await response.json();
  const parent = parents.find((candidate) => candidate.head.repo?.full_name === GITHUB_REPOSITORY);
  if (!parent) break;
  if (parent.state === "closed") {
    console.error(
      `土台の PR #${parent.number} はすでに閉じています。base を main に変えてください。`,
    );
    process.exit(1);
  }
  base = parent.base.ref;
}

console.log("PR の土台を確認しました。");
