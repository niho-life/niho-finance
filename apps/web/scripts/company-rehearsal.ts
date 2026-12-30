import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  renameSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface Fixture {
  documentId: string;
  entryId: string;
  journalImportId: string;
  journalImportItemId: string;
  upload: string;
  database: string;
  sha256: string;
}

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
      timeout: 120_000,
      env: { ...env, ...variables },
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
    });
  } catch (error) {
    // Do not print the child's environment, upload URLs or a full snapshot on failure.
    const details = error as { stderr?: string; code?: string; status?: number; signal?: string };
    const reason = details.stderr
      ?.split("\n")
      .find((line) => /error:|fatal:|could not|assertionerror/i.test(line));
    throw new Error(
      `${program} ${args[0]}: ${reason?.replace(/[0-9a-f]{64}/g, "[redacted]") ?? details.code ?? details.signal ?? details.status ?? "failed"}`,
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

function provision(company: "a" | "b" | "restore") {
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
  const line = output.trimEnd().split("\n").at(-1);
  try {
    return JSON.parse(line ?? "") as T;
  } catch {
    throw new Error(`Invalid rehearsal output for ${action}`);
  }
}

const failures: unknown[] = [];
// A terminal interrupt can stop a child while the server is still running.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    process.exitCode = signal === "SIGINT" ? 130 : 143;
  });
}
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
  const pairA = { company: "a", own: first, other: second };
  const pairB = { company: "b", own: second, other: first };
  const backupA = worker<{ path: string; balances: string }>(a, "backup", pairA);
  const backupB = worker<{ path: string; balances: string }>(b, "backup", pairB);
  assert.notEqual(backupA.balances, backupB.balances);
  assert.notEqual(backupA.path, backupB.path);
  const before = worker(b, "compare", pairB);
  worker(b, "rejectRestore", { ...pairB, source: backupA.path });
  const target = provision("restore");
  assert.equal(worker(target, "empty", { company: "restore" }), true);
  const original = a.NIHO_FINANCE_STORAGE_DIR;
  assert.notEqual(original, target.NIHO_FINANCE_STORAGE_DIR);
  assert.notEqual(b.NIHO_FINANCE_STORAGE_DIR, target.NIHO_FINANCE_STORAGE_DIR);
  assert.equal(original, join(root, "a", "evidence"));
  const archive = join(root, "archived-evidence");
  renameSync(original, archive);
  cpSync(archive, target.NIHO_FINANCE_STORAGE_DIR, {
    recursive: true,
    errorOnExist: true,
    force: false,
  });
  const output = run(
    resolve(web, "../../node_modules/.bin/tsx"),
    [join(db, "scripts/restore-snapshot.ts"), backupA.path],
    target,
  );
  assert.match(output, /restore: OK niho_finance_restore /);
  worker(target, "restored", { ...pairA, company: "restore", expected: backupA.balances });
  assert.deepEqual(worker(b, "compare", pairB), before);
  console.log(
    "A 社の試算表・証憑を復元し、B 社の帳簿・証憑・バックアップが変わらないことを確認しました。",
  );
} catch (error) {
  failures.push(error);
} finally {
  // Stop before removing the cluster. Keep the directory if shutdown fails.
  try {
    if (existsSync(join(data, "postmaster.pid")))
      postgres("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
    rmSync(root, { recursive: true, force: true });
  } catch (cleanupError) {
    failures.push(cleanupError);
  }
}
if (failures.length === 1) throw failures[0];
if (failures.length > 1) throw new AggregateError(failures, "Rehearsal and cleanup failed");
