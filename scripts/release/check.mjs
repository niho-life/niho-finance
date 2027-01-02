import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { compare, repo, requireThat, version } from "../features/template/update/format.mjs";
import { sets } from "./package.mjs";

export const gh = (...args) =>
  execFileSync("gh", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      GH_TOKEN: process.env.GH_TOKEN,
      GH_REPO: repo,
      DOCKER_CONFIG: process.env.DOCKER_CONFIG,
    },
  });
export const api = (path) => JSON.parse(gh("api", "repos/" + repo + "/" + path));
export function releaseInfo() {
  const current = JSON.parse(readFileSync("package.json")).version;
  const log = readFileSync("CHANGELOG.md", "utf8").split(/^## /m)[1];
  const [, heading, date, notes] = log.match(/^([^\s]+)（(\d{4}-\d\d-\d\d)）\n([\s\S]+)$/);
  requireThat(
    version(current) &&
      heading === current &&
      new Date(date).toISOString().slice(0, 10) === date &&
      notes.trim() &&
      notes.trim().length <= 8192,
  );
  return { version: current, notes: notes.trim() };
}
export function checkJobs(jobs, sha, required) {
  const names = new Set(
    jobs
      .filter(
        (job) => job.head_sha === sha && job.conclusion === "success" && job.status === "completed",
      )
      .map((job) => job.name),
  );
  for (const name of required) requireThat(names.has(name), "CI: " + name);
}
const migrations = (ref) => {
  const { tree, truncated } = api("git/trees/" + ref + ":packages/db/prisma/migrations");
  requireThat(!truncated);
  return new Map(tree.map((entry) => [entry.path, entry.sha]));
};
// A version can be replaced when every migration it may have applied is still there, unchanged.
export function sources(versions, target, next, load) {
  const from = {};
  for (const old of versions) {
    if (compare(old, target) >= 0) continue;
    const previous = load(old);
    if ([...previous].every(([name, id]) => next.get(name) === id))
      from[old] = next.size > previous.size;
  }
  requireThat(!versions.length || Object.keys(from).length, "version");
  return from;
}
export const upgrades = (versions, target) =>
  sources(versions, target, migrations(process.env.GITHUB_SHA), (v) => migrations("v" + v));
function contains(branch, sha) {
  let result;
  try {
    result = api("compare/" + sha + "..." + branch);
  } catch {
    return false;
  }
  return ["ahead", "identical"].includes(result.status) && result.merge_base_commit.sha === sha;
}
function check() {
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_REF: ref } = process.env;
  const { version: current } = releaseInfo();
  requireThat(
    repository === repo &&
      ref === "refs/tags/v" + current &&
      api("commits/v" + current).sha === sha,
  );
  const branch = ["main", "release/" + current.split(".").slice(0, 2).join(".")].find((name) =>
    contains(name, sha),
  );
  requireThat(branch, "branch");
  const rules = api("rules/branches/" + branch);
  requireThat(
    rules.some((rule) => rule.type === "pull_request"),
    "branch",
  );
  const runs = api(
    "actions/workflows/ci.yml/runs?event=push&branch=" + branch + "&head_sha=" + sha,
  ).workflow_runs;
  const run = runs.find(
    (r) =>
      r.head_sha === sha &&
      r.head_branch === branch &&
      r.event === "push" &&
      r.path === ".github/workflows/ci.yml" &&
      r.conclusion === "success",
  );
  requireThat(run, "CI");
  const jobs = api("actions/runs/" + run.id + "/jobs?per_page=100");
  requireThat(jobs.total_count === jobs.jobs.length);
  const rule = JSON.parse(readFileSync(".github/main-ci-ruleset.json")).rules.find(
    (r) => r.type === "required_status_checks",
  );
  const required = rule.parameters.required_status_checks
    .map((r) => r.context)
    .filter((name) => name !== "pr-base");
  for (const active of rules) {
    if (active.type === "required_status_checks") {
      for (const check of active.parameters.required_status_checks) {
        if (check.context !== "pr-base") required.push(check.context);
      }
    }
  }
  checkJobs(jobs.jobs, sha, [
    ...required,
    "upgrade",
    "release-update",
    ...sets
      .slice(0, -1)
      .concat("contracts")
      .map((name) => "feature-app (" + name + ")"),
  ]);
  const matrix = sets.flatMap((set) =>
    ["amd64", "arm64"].map((arch) => ({
      set,
      arch,
      runner: arch === "amd64" ? "ubuntu-latest" : "ubuntu-24.04-arm",
    })),
  );
  writeFileSync(process.env.GITHUB_OUTPUT, "matrix=" + JSON.stringify(matrix) + "\n", {
    flag: "a",
  });
}
if (process.argv[1] === import.meta.filename) check();
