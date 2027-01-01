import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { load } from "js-yaml";
import { tick } from "./template/jobs.mjs";

const template = join(import.meta.dirname, "template");
const read = (file) => readFileSync(join(template, file), "utf8");
const company = [
  "--yes",
  "--mode",
  "company",
  "--domain",
  "finance.example.com",
  "--owner",
  "owner@example.com",
];
const handoff = ["--login", "handoff", "--system-url", "https://system.example.com/start"];

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "feature-setup-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (args, input = "") =>
    execFileSync(process.execPath, [join(template, "setup.mjs"), ...args], {
      cwd,
      input,
      encoding: "utf8",
      stdio: "pipe",
    });
  const file = join(cwd, ".env");
  return { run, file, env: () => parseEnv(readFileSync(file, "utf8")) };
}

test("local defaults, private secrets and repeated setup", (t) => {
  const { run, file, env } = fixture(t);
  assert.equal(run(["--yes"]), "docker compose up -d --build\n");
  const local = env();
  assert.equal(local.BIND_ADDRESS, "127.0.0.1");
  assert.equal(local.NIHO_FINANCE_APP_URL, "http://localhost");
  assert.equal(local.NIHO_FINANCE_HANDOFF_SECRET, "");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  const keys = [
    "DB_PASSWORD",
    "APP_PASSWORD",
    "OWN_PASSWORD",
    "HANDOFF_KEY",
    "NIHO_FINANCE_JOB_TOKEN",
    "NIHO_FINANCE_UPLOAD_SECRET",
  ];
  for (const key of keys) assert.match(local[key], /^[a-zA-Z0-9]{32,}$/);
  assert.equal(new Set(keys.map((key) => local[key])).size, keys.length);
  const personal = JSON.parse(local.NIHO_FINANCE_PERSONAL_DATA_KEYS);
  assert.match(personal.keys[personal.active], /^[a-zA-Z0-9]{43}$/);
  assert.equal(Buffer.from(personal.keys[personal.active], "base64url").length, 32);
  run([...company, ...handoff]);
  assert.equal(env().NIHO_FINANCE_HANDOFF_SECRET, local.HANDOFF_KEY);
  assert.equal(env().NIHO_FINANCE_ENV, "prod");
  for (const key of [...keys, "NIHO_FINANCE_PERSONAL_DATA_KEYS"])
    assert.equal(env()[key], local[key]);
  const current = env();
  run(["--yes"]);
  assert.deepEqual(env(), current);
});

test("OIDC callbacks, combined login and hidden defaults", (t) => {
  const { run, env, file } = fixture(t);
  writeFileSync(file + ".client", "example$secret");
  const oidc = ["--client-id", "demo", "--client-secret-file", ".env.client"];
  for (const [login, args, issuer] of [
    ["google+handoff", handoff.slice(2), "https://accounts.google.com"],
    [
      "microsoft",
      ["--tenant", "12345678-1234-1234-1234-123456789abc"],
      "https://login.microsoftonline.com/12345678-1234-1234-1234-123456789abc/v2.0",
    ],
    ["oidc", ["--issuer", "https://auth.example.com/issuer"], "https://auth.example.com/issuer"],
  ]) {
    const output = run([...company, "--login", login, ...args, ...oidc]);
    assert.match(output, /https:\/\/finance.example.com\/sign-in\/callback/);
    assert.equal(env().NIHO_FINANCE_OIDC_ISSUER, issuer);
    assert.equal(env().NIHO_FINANCE_OIDC_CLIENT_SECRET, "example$secret");
    assert.ok(!output.includes("example$secret"));
  }
  const output = run([], "\n\n\n\n\n\n\n");
  assert.ok(!output.includes("example$secret"));
  assert.match(output, /登録済み/);
});

test("bad answers fail before changing the file and interactive input retries", (t) => {
  const { run, env } = fixture(t);
  run(["--yes"]);
  const before = env();
  for (const args of [
    ["--domain", "http://example.com"],
    ["--owner", "a@@example.com"],
    ["--system-url", "http://example.com"],
    ["--login", "oidc", "--issuer", "https://example.com/?x=y"],
    ["--login", "microsoft", "--tenant", "common"],
  ]) {
    const base = [...company, ...handoff];
    const rest = base.filter((arg, i) => !args.includes(arg) && !args.includes(base[i - 1]));
    assert.throws(() => run([...rest, ...args]));
    assert.deepEqual(env(), before);
  }
  assert.match(
    run(
      [],
      "company\ninvalid\nfinance.example.com\nowner@example.com\nhandoff\nhttps://system.example.com\n",
    ),
    /ドメイン.*確認/,
  );
});

test("compose publishes only Caddy and waits for successful migration", () => {
  const { services } = load(read("compose.yaml"));
  assert.deepEqual(Object.keys(services).sort(), [
    "api",
    "app",
    "backup",
    "db",
    "jobs",
    "migrate",
    "proxy",
    "restore",
    "setup",
  ]);
  for (const [name, service] of Object.entries(services)) {
    assert.equal(Boolean(service.ports), name === "proxy");
    assert.ok(!service.network_mode);
    assert.ok(service.mem_limit && service.healthcheck && !service.user.startsWith("0"));
    assert.equal(
      service.restart,
      ["setup", "restore", "migrate"].includes(name) ? "no" : "unless-stopped",
    );
  }
  for (const name of ["app", "api", "jobs", "backup"]) {
    assert.equal(services[name].depends_on.migrate.condition, "service_completed_successfully");
  }
  assert.equal(services.app.image, services.api.image);
  for (const name of ["app", "jobs"]) {
    const { environment, volumes } = services[name];
    assert.equal(
      environment.NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS,
      "${NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS:-}",
    );
    assert.equal(environment.NODE_EXTRA_CA_CERTS, "${NODE_EXTRA_CA_CERTS:-}");
    assert.ok(volumes.includes("./certs:/certs:ro"));
  }
  assert.equal(
    services.jobs.environment.NIHO_FINANCE_APP_URL,
    services.app.environment.NIHO_FINANCE_APP_URL,
  );
  assert.equal(services.jobs.environment.NIHO_FINANCE_BACKUP_DIR, "/storage/exports");
  assert.match(read("Caddyfile"), /respond 404/);
  assert.match(read(".dockerignore"), /^\.env$/m);
});

test("a failed tick does not prevent the next authenticated request", async () => {
  let calls = 0;
  const request = async (url, init) => {
    assert.equal(url, "http://127.0.0.1:8080/api/jobs/tick");
    assert.equal(init.headers.authorization, "Bearer demo");
    if (++calls === 1) throw new Error("network");
    return Response.json({ ok: true });
  };
  assert.equal(await tick("demo", request), false);
  assert.equal(await tick("demo", request), true);
  assert.equal(calls, 2);
});
