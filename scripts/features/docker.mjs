import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, createHmac, randomUUID, generateKeyPairSync, sign } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:https";
import { request as httpRequest } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv, promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { exportImage } from "./image.mjs";

const feature = process.argv[2] ?? "attendance";
const { start, title } =
  {
    attendance: { start: "/attendance", title: "勤怠" },
    expenses: { start: "/expenses", title: "経費・支払" },
    invoicing: { start: "/sales", title: "売上・請求" },
    payroll: { start: "/payroll", title: "給与" },
    customers: { start: "/customers/list", title: "顧客" },
  }[feature] ?? {};
assert.ok(start, "Unknown feature");
const project = feature + process.pid;
const env = {
  ...process.env,
  COMPOSE_PROJECT_NAME: project,
  BUILDX_BUILDER: project,
  COMPOSE_BAKE: "true",
  BIND_ADDRESS: "127.0.0.1",
  ...(process.platform === "linux" && {
    FINANCE_UID: String(process.getuid()),
    FINANCE_GID: String(process.getgid()),
  }),
};
const command = (args, input) =>
  execFileSync("docker", args, {
    env,
    input,
    encoding: "utf8",
    stdio: "pipe",
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
const compose = (...args) => command(["compose", ...args]);
const tail = (text) =>
  String(text ?? "")
    .split("\n")
    .slice(-60)
    .join("\n");
const read = (file) => readFileSync(file, "utf8");
const settings = () => parseEnv(read(".env"));
const up = ["compose", "up", "-d"];
const tags = [];
const arch = process.arch === "x64" ? "amd64" : process.arch;
assert.ok(["amd64", "arm64"].includes(arch));
const run = promisify(execFile);
const owner = "owner@example.com";
const site = "finance.example.test";
const origin = "https://" + site;
const system = "https://system.example.test";
const services = [
  "db",
  "app",
  "api",
  "own",
  "backup",
  "proxy",
  ...(feature === "attendance" ? ["offsite"] : []),
];
const stats = () =>
  command(["stats", "--no-stream", "--format", "{{json .}}"])
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
function mib(value) {
  const match = /^([\d.]+)\s*([kMGT]?i?B)/i.exec(value);
  assert.ok(match, "Docker size: " + value);
  const unit = match[2].toLowerCase();
  const power = ["b", "k", "m", "g", "t"].indexOf(unit[0]);
  return (Number(match[1]) * (unit.includes("i") ? 1024 : 1000) ** power) / 1024 ** 2;
}

let buildPeak = 0;
const samples = [];
function sample() {
  const rows = stats();
  const values = services.map((name) => {
    const row = rows.find((item) => item.Name === project + "-" + name + "-1");
    if (!row && name === "offsite" && !settings().COMPOSE_PROFILES?.split(",").includes("offsite"))
      return 0;
    assert.ok(row, "Missing service: " + name);
    return mib(row.MemUsage);
  });
  samples.push([...values, values.reduce((sum, value) => sum + value, 0)]);
}

async function rebuild(expectFailure = false) {
  const task = run("docker", [...up, "--build"], { env, maxBuffer: 16 * 1024 * 1024 }).then(
    () => true,
    (error) => {
      if (!expectFailure) console.error(tail(error.stderr));
      return false;
    },
  );
  let done = false;
  void task.then(() => {
    done = true;
  });
  while (!done) {
    const rows = stats();
    for (const item of rows) {
      if (item.Name.startsWith("buildx_buildkit_" + project))
        buildPeak = Math.max(buildPeak, mib(item.MemUsage));
    }
    await sleep(500);
  }
  assert.equal(await task, !expectFailure, "compose up");
}

// Never replace a real release tag in the developer's image store.
function nameImage(version) {
  const image = "niho-finance-" + feature + ":" + version + "." + process.pid;
  const yaml = read("compose.yaml");
  const current = /image: "niho-finance-[^"]+"/g;
  assert.match(yaml, current);
  writeFileSync("compose.yaml", yaml.replaceAll(current, 'image: "' + image + '"'));
  tags.push(image);
  return image;
}

function loadVersion(version) {
  const image = nameImage(version);
  const file = exportImage(process.cwd(), image, arch, "../images", env);
  console.log("配布イメージ", image, "linux/" + arch);
  command(["load", "-i", file]);
  rmSync(file);
  return command(["image", "inspect", "--format", "{{.Id}}", image]);
}

async function startLoaded(id, failure) {
  // Plain up must work even when any attempt to use buildx would fail.
  const options = { env: { ...env, BUILDX_BUILDER: project + "-missing" } };
  const result = await run("docker", up, options).then(
    ({ stdout, stderr }) => {
      assert.doesNotMatch(stdout + stderr, /Building|Built|buildx build|#\d+ \[.*build/i);
      return true;
    },
    (error) => {
      if (!failure) console.error(tail(error.stderr));
      return false;
    },
  );
  assert.equal(result, !failure, "compose up with loaded image");
  if (failure) {
    assert.match(compose("logs", "--no-log-prefix", failure.service), failure.reason);
  } else {
    const container = compose("ps", "-aq", "migrate");
    assert.equal(command(["inspect", "--format", "{{.Image}}", container]), id);
    await ready();
  }
}

// The app notices a new version by itself and starts again, so the page of the old one can come first.
async function waitForOwn(cookie) {
  const hash = compose("exec", "-T", "app", "readlink", "/own/current").split("-")[0];
  for (let i = 0; i < 60; i++) {
    const settings = await http("/settings/own", { cookie }).catch(() => null);
    if (settings?.status === 200 && settings.text.includes(hash)) return settings.text;
    await sleep(500);
  }
  throw new Error("会社専用の版の切り替えを確認できません");
}

function report(loadedSamples = 0) {
  const peak = (rows, index) =>
    rows.length ? Math.max(...rows.map((row) => row[index])).toFixed(1) : "";
  assert.ok(buildPeak > 0, "Missing BuildKit memory sample");
  const table = [];
  for (const [index, name] of [...services, "合計"].entries()) {
    table.push({
      対象: name,
      "起動直後 MiB": samples[0][index].toFixed(1),
      "配布版の最大 MiB": peak(samples.slice(0, loadedSamples), index),
      "作り直した版の最大 MiB": peak(samples.slice(loadedSamples), index),
    });
  }
  table.push({ 対象: "build 中の最大 MiB", "最大 MiB": buildPeak.toFixed(1) });
  const images = new Set(compose("images", "-q").split("\n").filter(Boolean));
  for (const image of images) {
    const bytes = command(["image", "inspect", "--format", "{{.Size}}", image]);
    table.push({
      対象: "イメージ " + image.slice(0, 12),
      "容量 MiB": (Number(bytes) / 1024 ** 2).toFixed(1),
    });
  }
  const df = command(["system", "df", "-v"]);
  for (const name of ["postgres", "releases", "documents", "own"]) {
    const row = df.split("\n").find((line) => line.startsWith(project + "_" + name + " "));
    assert.ok(row, "Missing volume: " + name);
    table.push({ 対象: "ボリューム " + name, "容量 MiB": mib(row.split(/\s+/).at(-1)).toFixed(1) });
  }
  const cache = command(["buildx", "du", "--builder", project]);
  table.push({
    対象: "build キャッシュ",
    "容量 MiB": mib(cache.match(/Total:\s*(.*)/)[1]).toFixed(1),
  });
  console.table(table);
}

let caddy = ".caddy";
function http(path, headers = {}, body, method = body === undefined ? "GET" : "POST") {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: 443,
        servername: site,
        ca: read(caddy + "/caddy/pki/authorities/local/root.crt"),
        method,
        path,
        headers: { host: site, ...headers },
        timeout: 20000,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            bytes: Buffer.concat(chunks),
            text: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy());
    req.end(body);
  });
}

// The servers move to a new release by themselves, shortly after `up` returns.
function settled(run) {
  return ["app", "api"].every((service) => {
    const paths = "readlink /releases/current /proc/[0-9]*/cwd || true";
    const [current, ...running] = run("exec", "-T", service, "sh", "-c", paths).split("\n");
    return running.some((path) => path.startsWith("/releases/" + current));
  });
}

async function ready(run = compose) {
  let last;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      last = "An old release is running";
      if (settled(run)) {
        const result = await http("/api/health");
        if (result.status === 200 && JSON.parse(result.text).db) return;
        last = result.status + " " + result.text.slice(0, 200);
      }
    } catch (error) {
      // Caddy and the replacement server can still be starting.
      last = error;
    }
    await sleep(1000);
  }
  throw new Error("Health check failed: " + last);
}

function fixture(source) {
  return command(
    [
      "compose",
      "run",
      "--rm",
      "-T",
      "--no-deps",
      "--entrypoint",
      "node",
      "-v",
      "./.fixture:/fixture",
      "migrate",
      "--import",
      "tsx",
      "--input-type=module",
      "-",
    ],
    'import * as db from "@niho-finance/db";\n' +
      'const book = db.getPrismaClient(); const options = {actor: "owner@example.com"};\n' +
      source +
      "\nawait book.$disconnect();",
  );
}

function tick() {
  compose(
    "exec",
    "-T",
    "app",
    "node",
    "--input-type=module",
    "-e",
    'import {tick} from "/releases/current/jobs.mjs"; if (!await tick(process.env.NIHO_FINANCE_JOB_TOKEN)) process.exitCode = 1;',
  );
}

function register() {
  fixture(`
    import { writeFileSync } from "node:fs";
    await db.createCompany(book, { name: "架空株式会社", foundedOn: "2020-01-01", fiscalYearEndMonth: 12 }, options);
    await db.setCompanyFeature(book, "externalApi", true, options);
    const id = await db.createIntegration(book, { name: "見本", scopes: ["employees:read", "employees:write", "attendance:write"] }, options);
    const key = await db.issueIntegrationKey(book, id, options);
    writeFileSync("/fixture/key", key, { mode: 0o600, flag: "wx" });
  `);
  const key = read(".fixture/key");
  rmSync(".fixture/key");
  return key;
}

async function login(email) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const input =
    encode({ alg: "HS256" }) +
    "." +
    encode({ email, aud: origin, iat, exp: iat + 60, jti: randomUUID() });
  const ticket =
    input +
    "." +
    createHmac("sha256", settings().NIHO_FINANCE_HANDOFF_SECRET).update(input).digest("base64url");
  const result = await http(
    "/sign-in/handoff",
    {
      origin: system,
      "content-type": "application/x-www-form-urlencoded",
    },
    new URLSearchParams({ ticket, next: start }).toString(),
  );
  assert.equal(result.status, 303);
  if (email !== owner) {
    assert.equal(result.headers.location, origin + "/forbidden?reason=unregistered");
    for (const cookie of result.headers["set-cookie"] ?? []) assert.match(cookie, /=;.*Max-Age=0/i);
    return;
  }
  assert.equal(result.headers.location, origin + start);
  return result.headers["set-cookie"][0].split(";")[0];
}

async function api(key, path, data) {
  const res = await http(
    "/api/v1/" + path,
    {
      authorization: "Bearer " + key,
      "content-type": "application/json",
      "idempotency-key": randomUUID(),
    },
    data && JSON.stringify(data),
  );
  assert.equal(res.status, data ? 201 : 200, path);
  return JSON.parse(res.text);
}

async function page(path, cookie) {
  const result = await http(path, { cookie });
  assert.equal(result.status, 200, path);
  return result.text;
}

async function action(cookie, html, name, args) {
  const chunks = [...html.matchAll(/<script[^>]+src="([^"]+\.js)"/g)];
  for (const [, path] of chunks) {
    const source = await page(path, cookie);
    const id = source.match(
      new RegExp("[\"']([a-f0-9]{40,64})[\"'][^;]{0,120}[\"']" + name + "[\"']"),
    )?.[1];
    if (!id) continue;
    const result = await http(
      name === "approveOwnAction"
        ? "/settings/own"
        : name === "saveSettingsAction"
          ? "/attendance/settings"
          : "/attendance",
      {
        cookie,
        origin,
        "next-action": id,
        "content-type": "text/plain;charset=UTF-8",
        accept: "text/x-component",
      },
      JSON.stringify(args),
    );
    assert.equal(result.status, 200, name);
    assert.match(result.text, /"ok":true/, name);
    return;
  }
  throw new Error("Missing action " + name);
}

async function approve(cookie, path) {
  const settings = await waitForOwn(cookie);
  assert.match(settings, /承認して使い始める/);
  const denied = await http("/api/own/" + path, { cookie });
  assert.equal(denied.status, 403);
  assert.match(denied.text, /管理者の承認を待っています/);
  const hash = compose("exec", "-T", "app", "readlink", "/own/current").split("-")[0];
  const digest = settings.replaceAll('\\"', '"').match(/"digest":"([a-f0-9]{64})"/)?.[1];
  assert.ok(digest);
  await action(cookie, settings, "approveOwnAction", [hash, digest]);
  assert.doesNotMatch(await page("/settings/own", cookie), /承認して使い始める/);
}

async function checkOwnBrowser(cookie, kind) {
  const script = fileURLToPath(new URL("../../apps/web/scripts/smoke-browser.ts", import.meta.url));
  const { checkBrowser } = await import(script);
  await checkBrowser(new URL(origin), [], { cookie, kind });
}

async function hostile() {
  rmSync("apps/web/own", { recursive: true });
  cpSync(
    fileURLToPath(new URL("../../apps/web/test/own-hostile", import.meta.url)),
    "apps/web/own",
    { recursive: true },
  );
  const image = command(["image", "inspect", "--format", "{{.Id}}", tags.at(-1)]);
  compose("run", "--rm", "-T", "own-build");
  await startLoaded(image);
  const cookie = await login(owner);
  await approve(cookie, "test?mode=probe");
  await checkOwnBrowser(cookie, "probe");
  const run = (mode) => http("/api/own/test?mode=" + mode, { cookie });
  assert.deepEqual(JSON.parse((await run("probe")).text), []);
  for (const mode of ["call", "values", "read"]) assert.equal((await run(mode)).status, 403, mode);
  assert.deepEqual(JSON.parse((await run("ok")).text), { ok: true });
  for (const mode of ["loop", "heap", "grandchild", "large"]) {
    const failure = await run(mode);
    assert.ok(failure.status >= 400, mode);
    assert.deepEqual(JSON.parse((await run("ok")).text), { ok: true }, mode);
    assert.match(await page("/attendance", cookie), /勤怠/);
  }
  compose("stop", "own");
  assert.match(await page("/attendance", cookie), /勤怠/);
  assert.match((await run("ok")).text, /処理できませんでした/);
  compose("start", "own");
  for (let attempt = 0; attempt < 30; attempt++) {
    const result = await run("ok");
    if (result.status === 200) {
      assert.deepEqual(JSON.parse(result.text), { ok: true });
      return;
    }
    await sleep(500);
  }
  throw new Error("会社専用の処理が再開しませんでした");
}

async function flow(key) {
  await login("unknown@example.com");
  const cookie = await login(owner);
  await approve(cookie, "closings");
  const html = await page("/attendance", cookie);
  assert.match(html, /勤怠/);
  assert.match(html, /\/own\/closings/);
  assert.match(await page("/own/closings", cookie), /勤怠の締め履歴/);
  assert.match(await page("/settings", cookie), /\/settings\/own/);
  assert.match(await page("/settings/own", cookie), /会社専用の部分/);
  assert.deepEqual(JSON.parse(await page("/api/own/closings", cookie)), { items: [] });
  const now = Date.now();
  const yesterday = new Date(now + 9 * 3600000 - 86400000);
  const day = yesterday.getUTCDate();
  // The month closes on a day up to the 28th, or on its last day (31). Punches are accepted for
  // three days, so use the latest of these.
  const lastDay = new Date(yesterday.getTime() + 86400000).getUTCDate() === 1;
  const end = lastDay ? 31 : Math.min(day, 28);
  if (!lastDay) yesterday.setUTCDate(end);
  const date = yesterday.toISOString().slice(0, 10);
  const month = date.slice(0, 7);
  await action(cookie, await page("/attendance/settings", cookie), "saveSettingsAction", [
    {
      wageClosingDay: end,
      workStartMinutes: 540,
      workEndMinutes: 1080,
      breakMinutes: 60,
      weekdays: [1, 2, 3, 4, 5],
      legalHoliday: 0,
      weekStart: 0,
      publicHolidaysOff: true,
    },
    [],
  ]);
  const employee = { name: "架空 花子", kind: "employee", hiredOn: date };
  const { id } = await api(key, "employees", employee);
  const start = Date.parse(date + "T09:00:00+09:00");
  const late = start < now - 3 * 86400000;
  const clockIn = late ? Date.parse(date + "T23:59:59+09:00") : start;
  const punches = [
    ["clock_in", 0],
    ["break_start", 3],
    ["break_end", 4],
    ["clock_out", 9],
  ];
  for (const [kind, time] of punches) {
    await api(key, "attendance/punches", {
      employeeId: id,
      kind,
      punchedAt: new Date(clockIn + time * 3600000).toISOString(),
      externalId: randomUUID(),
    });
  }
  const review = await page("/attendance?month=" + month, cookie);
  const version = review.match(/\\"version\\":\\"([a-f0-9]{16})\\"/)?.[1];
  assert.ok(version, "Closing version");
  await action(cookie, review, "closeAction", [month, [{ id, version, replace: false }]]);
  // A background tick may already have claimed this slot in the disposable database.
  fixture('await book.scheduledJobSlot.deleteMany({ where: { jobName: "webhooks" } });');
  tick();
  assert.deepEqual(JSON.parse(await page("/api/own/closings", cookie)), { items: [{ month }] });
  const csv = await page("/attendance/export?kind=summary&month=" + month, cookie);
  assert.match(csv, /架空 花子/);
  assert.match(csv, /締め済み/);
  if (!late) assert.match(csv, /480/);
  assert.equal((await page("/api/own/trainings?employeeId=" + id, cookie)).includes("items"), true);
  sample();
  return employee;
}

const backups = () => readdirSync("backups").filter((name) => name.endsWith(".dump"));
const bucket = ".fixture/store";
const storage = project + "-store";
const recovery = project + "recovery";
const scratch = "../" + recovery;
const credentials = [randomUUID(), randomUUID()];
const endpoint = "https://store.example.test:9000";
const ca = "/certs/store.pem";
let serving = false;

function certificate(host, name) {
  command([
    "run",
    "--rm",
    "--user",
    settings().FINANCE_UID + ":" + settings().FINANCE_GID,
    "-v",
    process.cwd() + "/certs:/certs",
    "node:22-bookworm",
    "openssl",
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=" + host,
    "-addext",
    "subjectAltName=DNS:" + host,
    "-keyout",
    "/certs/" + name + ".key",
    "-out",
    "/certs/" + name + ".pem",
  ]);
}

function startStorage() {
  // The offsite profile is still disabled on the first installation.
  compose("create", "--no-build", "offsite-setup");
  mkdirSync(bucket + "/backups", { recursive: true });
  certificate("store.example.test", "store");
  command([
    "run",
    "-d",
    "--name",
    storage,
    "--network",
    project + "_outside",
    "--network-alias",
    "store.example.test",
    "--user",
    settings().FINANCE_UID + ":" + settings().FINANCE_GID,
    "-v",
    process.cwd() + "/" + bucket + ":/data",
    "-v",
    process.cwd() + "/certs:/certs:ro",
    "rclone/rclone:1",
    "serve",
    "s3",
    "/data",
    "--addr",
    ":9000",
    "--auth-key",
    credentials.join(","),
    "--cert",
    ca,
    "--key",
    "/certs/store.key",
  ]);
  serving = true;
  writeFileSync(".env", read(".env") + "NODE_EXTRA_CA_CERTS=" + ca + "\n");
  writeFileSync(".fixture/secret", credentials[1], { mode: 0o600 });
}

async function waitOffsite(check) {
  for (let n = 0; n < 75; n++) {
    const state = JSON.parse(compose("exec", "-T", "app", "cat", "/storage/status/offsite.json"));
    if (check(state)) return;
    await sleep(1000);
  }
  throw new Error("Offsite status timeout");
}

function recovered(...args) {
  return command(["compose", "-p", recovery, "--project-directory", scratch, ...args]);
}

async function fetchOffsite(snapshot) {
  startStorage();
  const options = [
    "--yes",
    "--endpoint",
    endpoint,
    "--region",
    "us-east-1",
    "--bucket",
    "backups",
    "--access-key",
    credentials[0],
    "--secret-key-file",
    "/project/.fixture/secret",
  ];
  compose("run", "--rm", "-T", "offsite-setup", ...options);
  compose("run", "--rm", "-T", "setup", "--yes");
  assert.equal(settings().COMPOSE_PROFILES, "api,offsite");
  assert.ok(settings().OFFSITE_RECIPIENT);
  compose("up", "-d");
  await waitOffsite((state) => state.lastName === snapshot && state.keyOnServer);
  const state = JSON.parse(compose("exec", "-T", "app", "cat", "/storage/status/offsite.json"));
  assert.equal(state.protected, false);
  assert.equal(state.keyConfirmed, false);
  sample();
  const stored = bucket + "/backups/" + site;
  const names = readdirSync(stored);
  for (const kind of ["files", "env", "dump"]) {
    const name = names.find((n) => n.startsWith(snapshot + "." + kind + ".") && n.endsWith(".age"));
    assert.ok(name);
    const bytes = readFileSync(stored + "/" + name);
    assert.ok(bytes.includes("age-encryption.org/v1"));
    for (const text of ["架空 花子", "sample evidence", settings().NIHO_FINANCE_PERSONAL_DATA_KEYS])
      assert.ok(!bytes.includes(text));
  }
  mkdirSync(scratch, { mode: 0o700 });
  for (const path of [
    "compose.yaml",
    "Caddyfile",
    "backup.sh",
    "apps/web/own",
    ".fixture/secret",
    "certs/store.pem",
  ])
    cpSync(path, scratch + "/" + path, { recursive: true });
  // The later checks rebuild the image under the same name.
  const image = tags.at(-1) + ".recovery";
  command(["tag", tags.at(-1), image]);
  writeFileSync(
    scratch + "/compose.yaml",
    read("compose.yaml").replaceAll('"' + tags.at(-1) + '"', '"' + image + '"'),
  );
  tags.push(image);
  mkdirSync(scratch + "/backups");
  mkdirSync(scratch + "/.caddy");
  cpSync("offsite-key.txt", scratch + "/offsite-key.txt");
  cpSync("offsite-key.txt", ".fixture/saved");
  compose(
    "run",
    "--rm",
    "-T",
    "offsite-setup",
    "--confirm",
    "--key-file",
    "/project/.fixture/saved",
  );
  rmSync(".fixture/saved");
  assert.ok(!existsSync("offsite-key.txt"));
  await waitOffsite((state) => state.keyConfirmed && !state.keyOnServer);
  recovered("create", "--no-build", "offsite-fetch");
  command(["network", "connect", "--alias", "store.example.test", recovery + "_outside", storage]);
  const output = recovered(
    "run",
    "--rm",
    "-T",
    "-e",
    "NODE_EXTRA_CA_CERTS=" + ca,
    "offsite-fetch",
    "--yes",
    ...options.slice(-4),
  );
  assert.ok(
    output.endsWith("docker compose run --rm restore " + snapshot + "\ndocker compose up -d"),
  );
  assert.equal(
    parseEnv(read(scratch + "/.env")).NIHO_FINANCE_PERSONAL_DATA_KEYS,
    settings().NIHO_FINANCE_PERSONAL_DATA_KEYS,
  );
  rmSync(scratch + "/offsite-key.txt");
  command(["rm", "-f", storage]);
  serving = false;
  compose("exec", "-T", "backup", "bash", "/releases/current/backup.sh", "snapshot");
  compose("restart", "offsite");
  await waitOffsite((state) => state.failure === "unreachable" && !state.keyOnServer);
  await ready();
  assert.match(await page("/attendance", await login(owner)), /架空 花子/);
  assert.ok(backups().some((name) => name > snapshot));
}

async function checkRecovery(snapshot, key) {
  compose("down", "--volumes", "--remove-orphans");
  caddy = scratch + "/.caddy";
  recovered("run", "--rm", "-T", "migrate");
  assert.equal(recovered("ps", "-q", "app", "proxy"), "");
  recovered("run", "--rm", "-T", "restore", snapshot);
  recovered("up", "-d");
  await ready(recovered);
  assert.equal((await api(key, "employees")).items[0].name, "架空 花子");
  assert.equal(
    recovered("exec", "-T", "app", "cat", "/storage/documents/sample"),
    "sample evidence",
  );
}

async function checkAccess() {
  const team = "example-team";
  const host = team + ".cloudflareaccess.com";
  const audience = "a".repeat(64);
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const keys = JSON.stringify({
    keys: [{ ...publicKey.export({ format: "jwk" }), kid: "test", alg: "RS256" }],
  });
  const now = Math.floor(Date.now() / 1000);
  const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");
  const unsigned =
    encode({ alg: "RS256", kid: "test" }) +
    "." +
    encode({
      iss: "https://" + host,
      aud: [audience],
      type: "app",
      sub: "test",
      email: owner,
      iat: now,
      nbf: now,
      exp: now + 600,
    });
  const assertion =
    unsigned + "." + sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url");

  recovered("rm", "-sf", "api", "offsite");
  cpSync("setup.mjs", scratch + "/setup.mjs");
  writeFileSync(scratch + "/.env.tunnel", randomUUID(), { mode: 0o600 });
  recovered(
    "run",
    "--rm",
    "-T",
    "setup",
    "--yes",
    "--login",
    "cloudflare",
    "--team",
    team,
    "--audience",
    audience,
    "--tunnel-token-file",
    ".env.tunnel",
    "--api",
    "no",
  );
  writeFileSync(scratch + "/Caddyfile", read("Caddyfile").replace("\n tls internal", ""));
  certificate(host, "access");
  for (const file of ["access.pem", "access.key"])
    cpSync("certs/" + file, scratch + "/certs/" + file);
  const config = read(scratch + "/.env").replace(
    /^NODE_EXTRA_CA_CERTS=.*$/m,
    "NODE_EXTRA_CA_CERTS=/certs/access.pem",
  );
  writeFileSync(scratch + "/.env", config);
  const server = recovery + "-certs";
  command([
    "run",
    "-d",
    "--name",
    server,
    "--network",
    recovery + "_front",
    "--network-alias",
    host,
    "-v",
    process.cwd() + "/certs:/certs:ro",
    "node:22-bookworm-slim",
    "node",
    "-e",
    `
      const fs = require("node:fs");
      require("node:https").createServer({
        cert: fs.readFileSync("/certs/access.pem"), key: fs.readFileSync("/certs/access.key")
      }, (req, res) => {
        if (req.url !== "/cdn-cgi/access/certs") return res.writeHead(404).end();
        res.setHeader("content-type", "application/json");
        res.end(${JSON.stringify(keys)});
      }).listen(443);
    `,
  ]);
  try {
    recovered("up", "-d", "--no-build", "db", "app", "backup", "proxy");
    const ports = command(["port", recovered("ps", "-q", "proxy")]);
    assert.match(ports, /80\/tcp -> 127\.0\.0\.1:80/);
    for (const line of ports.split("\n")) assert.match(line, / -> 127\.0\.0\.1:/);
    const open = (headers = {}, path = start) =>
      new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            host: "127.0.0.1",
            path,
            headers: { host: site, ...headers },
            signal: AbortSignal.timeout(10_000),
          },
          (res) => {
            res.setEncoding("utf8");
            let text = "";
            res.on("data", (chunk) => {
              text += chunk;
            });
            res.on("error", reject);
            res.on("end", () => resolve({ status: res.statusCode, text }));
          },
        );
        req.on("error", reject);
        req.end();
      });
    for (let n = 0; n < 60; n++) {
      if (
        await open({}, "/api/health").then(
          (r) => r.status === 200,
          () => false,
        )
      )
        break;
      await sleep(500);
    }
    assert.equal((await open()).status, 401);
    assert.equal((await open({ "Cf-Access-Authenticated-User-Email": owner })).status, 401);
    for (const path of ["/api/v1", "/api/v1/openapi.json", "/api/jobs", "/api/jobs/tick"]) {
      assert.deepEqual(await open({}, path), { status: 404, text: "" }, path);
    }
    const headers = { "Cf-Access-Jwt-Assertion": assertion };
    const wrongHost = await open({ ...headers, host: "other.example.com" });
    assert.equal(wrongHost.text, "");
    const page = await open(headers);
    assert.equal(page.status, 200);
    assert.match(page.text, /架空 花子/);
  } finally {
    command(["rm", "-f", server]);
  }
}

const release = () => compose("exec", "-T", "app", "readlink", "/releases/current");

function checkIsolation() {
  for (const service of ["db", "backup"]) {
    compose(
      "exec",
      "-T",
      service,
      "bash",
      "-ec",
      `
      pg_isready -h db
      if timeout 3 bash -c 'exec 3<>/dev/tcp/1.1.1.1/443'; then exit 1; fi
      `,
    );
  }
  // Check the address as well as the name, so a missing DNS entry alone cannot pass.
  const db = command([
    "inspect",
    "--format",
    "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}",
    compose("ps", "-q", "db"),
  ]);
  assert.match(db, /^\d+\.\d+\.\d+\.\d+$/);
  compose(
    "exec",
    "-T",
    "proxy",
    "sh",
    "-ec",
    `
    command -v nc
    for host in db ${db}; do
      if nc -w 2 "$host" 5432 </dev/null; then exit 1; fi
    done
    `,
  );
  for (const service of ["app", "api"]) {
    compose(
      "exec",
      "-T",
      service,
      "node",
      "-e",
      `
      const fs = require("node:fs");
      const assert = require("node:assert/strict");
      fs.accessSync("/storage", fs.constants.W_OK);
      if (process.env.SERVICE !== "api") {
        for (const dir of [".next/cache", "cache"]) {
          const path = "/releases/current/apps/web/" + dir;
          assert.ok(fs.realpathSync(path).startsWith("/tmp/"));
          fs.accessSync(path, fs.constants.W_OK);
        }
      }
      for (const file of ["/releases/.probe", "/.probe"]) {
        assert.throws(() => fs.writeFileSync(file, "", { flag: "wx" }), { code: "EROFS" });
      }
      `,
    );
  }
}

function checkAppLogs(run = compose) {
  assert.doesNotMatch(
    run("logs", "--no-color", "app"),
    /EROFS|EACCES|EPERM|ENOSPC|read-only file system|failed to (?:write|update).*cache/i,
  );
}

async function rejectMissingSettings(id) {
  await startLoaded(id, { service: "prepare", reason: /先に setup を動かす/ });
  assert.equal(compose("ps", "-q"), "");
}

async function checkEvidence(cookie) {
  const bytes = Buffer.from("date,amount\n2026-12-01,1000\n");
  const file = {
    originalName: "sample.csv",
    source: "upload",
    mime: "text/csv",
    byteSize: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
  const post = async (path, body) => {
    const result = await http(
      path,
      { cookie, origin, "content-type": "application/json" },
      JSON.stringify(body),
    );
    assert.equal(result.status, 200, path);
    return JSON.parse(result.text);
  };
  const upload = await post("/api/documents/prepare", file);
  assert.equal(upload.kind, "upload");
  assert.equal(upload.method, "PUT");
  const target = new URL(upload.url, origin);
  assert.equal(target.origin, origin);
  assert.equal(target.pathname, "/api/documents/upload");
  const sent = await http(
    target.pathname + target.search,
    { cookie, origin, ...upload.headers },
    bytes,
    upload.method,
  );
  assert.equal(sent.status, 200, "upload");
  const saved = await post("/api/documents/complete", {
    ...file,
    key: upload.key,
    mime: upload.mime,
  });
  assert.equal(saved.duplicate, false);
  assert.ok(saved.documentId);
  const result = await http(`/api/documents/${saved.documentId}/file`, { cookie });
  assert.equal(result.status, 200, "file");
  assert.deepEqual(result.bytes, bytes);
}

async function verify() {
  const first = feature === "attendance" && loadVersion("0.0");
  const setup = [
    "run",
    "--rm",
    "-T",
    "setup",
    "--yes",
    "--mode",
    "company",
    "--domain",
    site,
    "--owner",
    owner,
    "--api",
    "yes",
    "--login",
    "handoff",
    "--system-url",
    system + "/start",
  ];
  if (first) await rejectMissingSettings(first);
  compose(...setup);
  writeFileSync("Caddyfile", read("Caddyfile").replace("{$SITE} {", "{$SITE} {\n tls internal"));
  if (feature !== "attendance") {
    nameImage("0.0");
    await rebuild();
    await ready();
    sample();
    const books = `
      const today = db.todayInJapan();
      await db.createFirstFiscalYear(book, { ...db.proposeExternalFiscalYear(company, today), consumptionTax: "exempt", accountingMethod: "tax_inclusive" }, options);
      await book.$transaction(tx => db.ensureFiscalYears(tx, today));
      await db.bootstrapStandardData(book, options);
      await db.skipSetupStep(book, "wallets", options);
    `;
    // 受注・粗利と工数は、設定を変えなくても使える。
    const customers = `
      const customer = await db.createCustomer(book, { name: "架空商店", kind: "company" }, options);
      const deal = await db.createDeal(book, customer.id, { title: "架空の制作" }, options);
      await db.saveDealOrder(book, deal.id, { title: "受注", orderedOn: db.todayInJapan(), amount: "12345" }, options);
      console.log(deal.id);
    `;
    const id = fixture(`
      await db.registerFirstOwner(book, options.actor, options);
      const company = await db.createCompany(book, { name: "架空株式会社", foundedOn: "2020-01-01", fiscalYearEndMonth: 12 }, options);
      ${feature === "customers" ? customers : books}
      ${
        feature === "invoicing"
          ? `
        const partner = await db.createPartner(book, { name: "架空取引先", kind: "customer" }, options);
        const draft = await db.createInvoiceDraft(book, {
          partnerId: partner.id, docType: "quote", title: "架空の品物", issueDate: today, pricesIncludeTax: false,
          lines: [{ name: "品物", quantity: "1", unitPrice: "1000", taxCategoryCode: "sales_10" }],
        }, options);
        console.log(draft.id);
      `
          : ""
      }
    `);
    const cookie = await login(owner);
    const html = await page(start, cookie);
    assert.ok(html.includes("<title>" + title), "Unexpected page: " + start);
    if (feature === "expenses") {
      await checkEvidence(cookie);
    } else if (feature === "invoicing") {
      const result = await http(`/invoices/${id}/pdf`, { cookie });
      assert.equal(result.status, 200, "invoice PDF");
      assert.match(result.headers["content-type"], /^application\/pdf/);
      assert.equal(result.bytes.subarray(0, 5).toString(), "%PDF-");
      cpSync("apps/web/samples/own", "apps/web/own", { recursive: true });
      compose("run", "--rm", "-T", "own-build");
      const image = command(["image", "inspect", "--format", "{{.Id}}", tags.at(-1)]);
      await startLoaded(image);
      await approve(cookie, "visits");
      await checkOwnBrowser(cookie, "visits");
    } else if (feature === "customers") {
      assert.match(await page("/customers/deals/" + id, cookie), /12,345/);
      assert.match(await page("/customers/profit/export", cookie), /架空商店,架空の制作/);
      assert.match(await page("/customers/hours", cookie), /<title>工数/);
    } else {
      assert.match(await page("/payroll/employees", cookie), /<title>従業員/);
    }
    tick();
    sample();
    report();
    return;
  }
  const config = settings();
  const contents = read(".env");
  writeFileSync(".env", contents.replace(/^NIHO_FINANCE_JOB_TOKEN=.*$/m, ""));
  await rejectMissingSettings(first);
  writeFileSync(".env", contents);
  compose("run", "--rm", "-T", "setup", "--yes");
  assert.ok(
    JSON.stringify(settings()) === JSON.stringify(config),
    "setup changed the configuration",
  );
  compose("config", "--quiet");
  mkdirSync(".fixture", { mode: 0o700 });
  const migrations = "packages/db/prisma/migrations";
  await startLoaded(first);
  checkIsolation();
  sample();
  for (const [method, path, status] of [
    ["GET", "/api/v1/openapi.json", 200],
    ["GET", "/api/v1/changes/latest", 401],
    ["GET", "/api/jobs", 404],
    ["POST", "/api/jobs/tick", 404],
    ["GET", "/api/health", 200],
  ]) {
    const result = await http(path, {}, undefined, method);
    assert.equal(result.status, status, path);
    if (status === 404) assert.equal(result.text, "", path);
    if (path === "/api/v1/openapi.json") assert.ok(JSON.parse(result.text).openapi);
    if (path === "/api/v1/changes/latest")
      assert.equal(JSON.parse(result.text).code, "invalid_key");
    if (path === "/api/health") assert.equal(JSON.parse(result.text).service, "web");
  }
  compose(
    "exec",
    "-T",
    "app",
    "node",
    "--input-type=module",
    "-e",
    `
    const response = await fetch("http://127.0.0.1:8080/api/jobs/tick", {
      method: "POST", headers: {authorization: "Bearer incorrect"}
    });
    if (![401, 403, 503].includes(response.status)) process.exitCode = 1;
  `,
  );
  assert.ok(
    backups().some((file) => file.includes("-daily-")),
    "Missing daily backup",
  );
  assert.equal(command(["port", compose("ps", "-q", "db")]), "");
  fixture("await db.registerFirstOwner(book, options.actor, options);");
  const key = register();
  assert.match(await page("/attendance", await login(owner)), /勤怠/);
  assert.deepEqual((await api(key, "employees")).items, []);
  sample();
  const old = release();
  const before = backups();
  // Upgrade an unmodified installation with a second archive and a new migration.
  mkdirSync(migrations + "/99999999999998_next");
  writeFileSync(migrations + "/99999999999998_next/migration.sql", "SELECT 1;");
  const next = loadVersion("0.1");
  assert.notEqual(next, first);
  await startLoaded(next);
  for (let n = 0; n < 30; n++) {
    try {
      if (release() !== old) break;
    } catch {
      // The old server is stopping.
    }
    await sleep(1000);
  }
  await ready();
  assert.notEqual(release(), old);
  assert.ok(
    backups().some((name) => name.includes("-before-") && !before.includes(name)),
    "No upgrade backup",
  );
  fixture(
    'if (!await book.user.findUnique({ where: { email: options.actor } })) throw new Error("Lost owner");',
  );
  assert.match(await page("/attendance", await login(owner)), /勤怠/);
  assert.deepEqual((await api(key, "employees")).items, []);
  sample();
  const updated = release();
  const loadedSamples = samples.length;
  cpSync("apps/web/samples/own-employees", "apps/web/own", { recursive: true });
  await startLoaded(next);
  await ready();
  assert.match(compose("logs", "--no-log-prefix", "migrate"), /docker compose run --rm own-build/);
  assert.equal(release(), updated);
  compose("run", "--rm", "-T", "own-build");
  await startLoaded(next);
  assert.equal(release(), updated);
  const custom = command(["image", "inspect", "--format", "{{.Id}}", tags.at(-1)]);
  assert.equal(custom, next);
  const employee = await flow(key);
  const active = compose("exec", "-T", "app", "readlink", "/own/current");
  const file = "own-dist/current/server.mjs";
  const original = read(file);
  for (const kind of ["hash", "link", "extra"]) {
    if (kind === "hash") writeFileSync(file, original + " ");
    if (kind === "link") {
      rmSync(file);
      symlinkSync("view.html", file);
    }
    if (kind === "extra") writeFileSync("own-dist/current/box.mjs", "extra");
    await startLoaded(custom);
    assert.match(compose("logs", "--no-log-prefix", "migrate"), /ハッシュ/);
    assert.equal(compose("exec", "-T", "app", "readlink", "/own/current"), active);
    const cookie = await login(owner);
    assert.match(await page("/attendance", cookie), /勤怠/);
    assert.ok(JSON.parse(await page("/api/own/closings", cookie)).items);
    rmSync("own-dist/current/box.mjs", { force: true });
    rmSync(file);
    writeFileSync(file, original);
  }
  compose(
    "exec",
    "-T",
    "app",
    "node",
    "-e",
    'require("node:fs").writeFileSync("/storage/documents/sample", "sample evidence")',
  );
  // It restarts by itself within a minute of a new release, which would cut off the snapshot.
  compose("restart", "backup");
  const prior = backups();
  compose("exec", "-T", "backup", "bash", "/releases/current/backup.sh", "snapshot");
  const snapshot = backups().find((name) => !prior.includes(name));
  assert.ok(snapshot);
  await api(key, "employees", { ...employee, name: "架空 太郎" });
  assert.equal((await api(key, "employees")).items.length, 2);
  compose("run", "--rm", "-T", "restore", snapshot);
  await ready();
  assert.equal((await api(key, "employees")).items.length, 1);
  await fetchOffsite(snapshot);
  const beforeRestart = backups();
  // Finder and tools leave files that the image does not hold.
  writeFileSync("apps/web/own/.DS_Store", "x");
  writeFileSync("apps/web/own/debug.log", "x");
  await startLoaded(custom);
  assert.deepEqual(
    backups().filter((name) => name.includes("-before-")),
    beforeRestart.filter((name) => name.includes("-before-")),
  );
  await hostile();
  const hostileRelease = release();
  mkdirSync(migrations + "/99999999999999_broken");
  writeFileSync(migrations + "/99999999999999_broken/migration.sql", "SELECT 1/0;");
  // A new Caddyfile recreates the entrance. It must open even though the migration fails.
  writeFileSync(
    "compose.yaml",
    read("compose.yaml").replace(/caddyfile: ".*"/, 'caddyfile: "new"'),
  );
  await rebuild(true);
  await ready();
  assert.equal(release(), hostileRelease);
  assert.match(compose("logs", "--no-log-prefix", "migrate"), /移行失敗 控え .*\.dump 理由/);
  assert.match(await page("/attendance", await login(owner)), /架空 花子/);
  checkAppLogs();
  sample();
  report(loadedSamples);
  await checkRecovery(snapshot, key);
  await checkAccess();
  checkAppLogs(recovered);
}

try {
  command(["buildx", "create", "--driver", "docker-container", "--name", project]);
  command(["buildx", "inspect", "--bootstrap", project]);
  await verify();
} catch (error) {
  // The installation is disposable: its settings and people are fictional.
  console.error(error instanceof Error ? error.stack : error);
  if (error?.stderr) console.error(tail(error.stderr));
  try {
    console.error(compose("ps", "-a"));
    console.error(compose("logs", "--no-color", "--tail", "60"));
    if (existsSync(scratch + "/compose.yaml")) {
      console.error(recovered("ps", "-a"));
      console.error(recovered("logs", "--no-color", "--tail", "60"));
    }
  } catch {
    // Nothing was started.
  }
  process.exitCode = 1;
} finally {
  try {
    if (serving) command(["rm", "-f", storage]);
    if (existsSync(scratch + "/compose.yaml")) recovered("down", "--volumes", "--remove-orphans");
    compose("down", "--volumes", "--remove-orphans", "--rmi", "local");
  } finally {
    command(["buildx", "rm", project]);
    // compose down may already have removed the image in use.
    if (tags.length) command(["image", "rm", "--force", ...tags]);
  }
}
