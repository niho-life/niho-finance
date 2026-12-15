import { execFileSync } from "node:child_process";

const directory = "packages/db/prisma/migrations/";
const [base, head = "HEAD"] = process.argv.slice(2);

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" });
}

function listFiles(tree) {
  return git("ls-tree", "-r", "--name-only", "-z", tree, "--", directory)
    .split("\0")
    .filter((file) => file.endsWith("/migration.sql"));
}

function validate(previous, current) {
  const added = new Set(current.filter((file) => !previous.includes(file)));
  const timestamps = new Map();
  const problems = [];
  for (const file of current) {
    const name = file.slice(directory.length).split("/")[0];
    const timestamp = /^(\d{14})_.+$/.exec(name)?.[1];
    if (!timestamp) {
      if (added.has(file)) problems.push(`migration名には秒までの時刻が必要です: ${name}`);
      continue;
    }
    const group = timestamps.get(timestamp) ?? [];
    group.push(file);
    timestamps.set(timestamp, group);
  }

  for (const [timestamp, files] of timestamps) {
    if (files.length > 1 && files.some((file) => added.has(file))) {
      problems.push(
        `migrationの時刻 ${timestamp} が重複しています: ${files.map((file) => file.split("/").at(-2)).join(", ")}`,
      );
    }
  }
  return problems;
}

if (!base) {
  console.error(
    "比較元と比較先を指定してください。 node scripts/ci/check-migrations.mjs <base> [head]",
  );
  process.exit(1);
}

const from = git("rev-parse", "--verify", "--end-of-options", `${base}^{tree}`).trim();
const to = git("rev-parse", "--verify", "--end-of-options", `${head}^{tree}`).trim();
const changes = git("diff", "--name-status", "--no-renames", "-z", from, to, "--", directory)
  .split("\0")
  .filter(Boolean);
const problems = validate(listFiles(from), listFiles(to));
for (let index = 0; index < changes.length; index += 2) {
  const [status, file] = changes.slice(index, index + 2);
  if (status !== "A" && file.endsWith("/migration.sql")) {
    problems.push(`適用済み migration の変更・削除は禁止です: ${file}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log("migrationの変更・時刻の検査に合格しました。");
}
