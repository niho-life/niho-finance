import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../", import.meta.url));
const db = resolve(web, "../../packages/db");
const bin = execFileSync("pg_config", ["--bindir"], { encoding: "utf8" }).trim();
const root = realpathSync(mkdtempSync("/tmp/finance-rehearsal-"));
const data = join(root, "pg");
const env = { PATH: process.env.PATH, HOME: root, LANG: "C", NODE_ENV: "test" as const };
const adminPassword = randomBytes(32).toString("hex");
const passwordFile = join(root, "password");
function run(
  program: string,
  args: string[],
  variables: Record<string, string> = {},
  input?: string,
) {
  try {
    return execFileSync(program, args, {
      cwd: root,
      input,
      env: { ...env, ...variables },
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    // Do not print the child's environment, upload URLs or a full snapshot on failure.
    const details = error as { stderr?: string };
    const reason = details.stderr?.split("\n").find((line) => /Error|FATAL|^error:/.test(line));
    throw new Error(
      `${program} ${args[0]}: ${reason?.replace(/[0-9a-f]{64}/g, "[redacted]") ?? "failed"}`,
    );
  }
}
const postgres = (program: string, args: string[]) => run(join(bin, program), args);
const sql = (statement: string) =>
  run(
    join(bin, "psql"),
    ["-X", "-h", root, "-U", "rehearsal", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
    { PGPASSWORD: adminPassword },
    statement,
  );

function provision(company: "a" | "b") {
  const role = "book_" + company;
  const name = "niho_finance_" + company;
  const password = randomBytes(32).toString("hex");
  sql(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`);
  sql(`CREATE DATABASE ${name} OWNER ${role}`);
  sql(`REVOKE CONNECT ON DATABASE ${name} FROM PUBLIC`);
  const url = new URL(`postgresql://${role}@localhost/${name}`);
  url.password = password;
  url.searchParams.set("host", root);
  const variables = {
    DATABASE_URL: url.href,
    NIHO_FINANCE_ENV: "local",
    NIHO_FINANCE_STORAGE: "local",
    NIHO_FINANCE_STORAGE_DIR: join(root, company, "evidence"),
    NIHO_FINANCE_BACKUP_DIR: join(root, company, "backup"),
    NIHO_FINANCE_UPLOAD_SECRET: randomBytes(32).toString("hex"),
  };
  const prisma = resolve(db, "../../node_modules/.bin/prisma");
  run(prisma, ["migrate", "deploy", "--config", join(db, "prisma.config.ts")], variables);
  return variables;
}

function worker<T>(variables: ReturnType<typeof provision>, action: string, input: unknown): T {
  const output = run(
    resolve(web, "../../node_modules/.bin/tsx"),
    [
      "--tsconfig",
      join(web, "tsconfig.json"),
      join(web, "scripts/company-rehearsal-worker.ts"),
      action,
    ],
    { ...variables, REHEARSAL_INPUT: JSON.stringify(input) },
  );
  return JSON.parse(output) as T;
}

type Fixture = { documentId: string; entryId: string; upload: string; database: string };

try {
  writeFileSync(passwordFile, adminPassword, { mode: 0o600 });
  postgres("initdb", [
    "-D",
    data,
    "-U",
    "rehearsal",
    "--auth-local=scram-sha-256",
    "--pwfile",
    passwordFile,
    "--auth-host=reject",
    "--locale=C",
    "-E",
    "UTF8",
  ]);
  rmSync(passwordFile);
  // Only the private socket under this run's directory exists. No TCP listener or developer DB.
  postgres("pg_ctl", [
    "-D",
    data,
    "-l",
    join(root, "postgres.log"),
    "-o",
    `-h '' -k ${root}`,
    "-w",
    "start",
  ]);
  const a = provision("a");
  const b = provision("b");
  assert.notEqual(a.NIHO_FINANCE_UPLOAD_SECRET, b.NIHO_FINANCE_UPLOAD_SECRET);
  assert.notEqual(a.NIHO_FINANCE_STORAGE_DIR, b.NIHO_FINANCE_STORAGE_DIR);
  assert.notEqual(a.NIHO_FINANCE_BACKUP_DIR, b.NIHO_FINANCE_BACKUP_DIR);
  const first = worker<Fixture>(a, "seed", "a");
  const second = worker<Fixture>(b, "seed", "b");
  assert.notEqual(first.documentId, second.documentId);
  assert.notEqual(first.entryId, second.entryId);
  worker(a, "check", { company: "a", own: first, other: second });
  worker(b, "check", { company: "b", own: second, other: first });
  console.log("2 社の利用者・帳簿・証憑・署名・DB 接続の分離を確認しました。");
} finally {
  // Stop before removing the cluster. Keep the directory if shutdown fails.
  if (existsSync(join(data, "postmaster.pid")))
    postgres("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  rmSync(root, { recursive: true, force: true });
}
