import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { load } from "js-yaml";
import { check } from "./template/setup.mjs";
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
const audience = "a".repeat(64);
const cloudflare = [
  "--team",
  "example-team",
  "--audience",
  audience,
  "--tunnel-token-file",
  ".env.tunnel",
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

test("配る版と戻す版のどちらかが違えば控えを取る", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "feature-backup-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = read("backup.sh")
    .replaceAll("/own", "./own")
    .split("pending() {")[1]
    .split("\n}")[0];
  const check = () =>
    execFileSync(
      "bash",
      [
        "-c",
        `sql() { if [[ "$1" == *own_release* ]]; then echo active; else echo migration; fi; }
    find() { echo migration; }
    stat() { wc -c < "$3"; }
    sha256sum() { cat "$1"; }
    pending() {${script}
    }
    pending; echo $?`,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  mkdirSync(join(cwd, "own-dist/current"), { recursive: true });
  mkdirSync(join(cwd, "own/first"), { recursive: true });
  symlinkSync("first", join(cwd, "own/current"));
  const put = (name, value) => writeFileSync(join(cwd, name, "current/manifest.json"), value);
  assert.equal(check(), "1");
  put("own-dist", "active");
  put("own", "active");
  assert.equal(check(), "1");
  put("own", "other");
  assert.equal(check(), "0");
  put("own", "active");
  put("own-dist", "other");
  assert.equal(check(), "0");
  put("own-dist", "x".repeat(1048577));
  assert.equal(check(), "1");
  rmSync(join(cwd, "own-dist/current/manifest.json"));
  symlinkSync("../../own/first/manifest.json", join(cwd, "own-dist/current/manifest.json"));
  put("own", "other");
  assert.equal(check(), "0");
  rmSync(join(cwd, "own/current/manifest.json"));
  assert.equal(check(), "1");
});

test("local defaults, private secrets and repeated setup", (t) => {
  const { run, file, env } = fixture(t);
  assert.equal(run(["--yes"]), "docker compose up -d\n");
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
  writeFileSync(
    file,
    readFileSync(file, "utf8") + "COMPOSE_PROFILES=offsite\nOFFSITE_BUCKET=example\n",
  );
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
  const output = run([], "\n\n\n\n\n\n\n\n");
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
      "company\ninvalid\nfinance.example.com\nowner@example.com\nhandoff\nhttps://system.example.com\n\n",
    ),
    /ドメイン.*確認/,
  );
});

test("会社利用の既定、秘密の入力、API と他の profile の切り替え", (t) => {
  const { run, file, env } = fixture(t);
  const token = "example-" + process.pid;
  writeFileSync(file + ".tunnel", token);
  assert.ok(!run([...company, ...cloudflare]).includes(token));
  assert.equal(env().LOGIN, "cloudflare");
  assert.equal(env().COMPOSE_PROFILES, "cloudflare");
  assert.equal(env().BIND_ADDRESS, "127.0.0.1");
  assert.equal(env().CADDY_SITE, "http://finance.example.com");
  assert.equal(env().NIHO_FINANCE_APP_URL, "https://finance.example.com");
  assert.equal(env().TUNNEL_TOKEN, token);
  assert.equal(env().NIHO_FINANCE_ACCESS_API_AUDIENCE, "");
  writeFileSync(file, readFileSync(file, "utf8") + "COMPOSE_PROFILES=other,offsite,cloudflare\n");
  run(["--yes", "--api", "yes", "--api-audience", "b".repeat(64)]);
  assert.equal(env().COMPOSE_PROFILES, "other,offsite,cloudflare,api");
  const before = readFileSync(file, "utf8");
  run(["--yes"]);
  assert.equal(readFileSync(file, "utf8"), before);
  for (const args of [
    ["--api-audience", audience],
    ["--team", "-team"],
    ["--audience", "short"],
    ["--tunnel-token-file", "../.env.tunnel"],
    ["--login", "cloudflare+handoff"],
    ["--login", "cloudflare", "--client-id", "test"],
    ["--api", "on"],
  ]) {
    assert.throws(() => run(["--yes", ...args]));
    assert.equal(readFileSync(file, "utf8"), before);
  }
  run(["--yes", ...handoff]);
  assert.equal(env().COMPOSE_PROFILES, "other,offsite,api");
  assert.equal(env().TUNNEL_TOKEN, "");
  assert.equal(env().NIHO_FINANCE_ACCESS_TEAM, "");
  assert.equal(env().NIHO_FINANCE_ACCESS_AUDIENCE, "");
  assert.equal(env().NIHO_FINANCE_ACCESS_API_AUDIENCE, "");
  run(["--yes", "--api", "no"]);
  assert.equal(env().COMPOSE_PROFILES, "other,offsite");
  assert.match(run(["check"]), /Cloudflare Access を使う設定ではありません/);
});

test("対話でトンネルのトークンを隠し、使わない profile を消す", (t) => {
  const { run, env } = fixture(t);
  const token = "example-" + process.pid;
  const output = run(
    [],
    [
      "company",
      "finance.example.com",
      "owner@example.com",
      "",
      "example-team",
      audience,
      token,
      "no",
      "",
    ].join("\n"),
  );
  assert.ok(!output.includes(token));
  assert.equal(env().TUNNEL_TOKEN, token);
  run(["--yes", "--mode", "local"]);
  assert.equal(env().COMPOSE_PROFILES, undefined);
  assert.equal(env().TUNNEL_TOKEN, "");
});

test("setup check は公開先・偽の見出し・直接の接続・公開の番号を確かめる", async (t) => {
  const { run, file, env } = fixture(t);
  writeFileSync(file + ".tunnel", "example");
  run([...company, ...cloudflare]);
  const lines = [];
  const seen = [];
  const access = "https://example-team.cloudflareaccess.com";
  const options = {
    print: (line) => lines.push(line),
    request: async (url, init) => {
      seen.push([url, init]);
      if (url === access + "/cdn-cgi/trace") return new Response("ip=192.0.2.1\n");
      return Response.redirect(access + "/cdn-cgi/access/login/finance.example.com?kid=a", 302);
    },
    local: async (host) => (host === "finance.example.com" ? 401 : 200),
    probe: async (ip, port) => ip !== "192.0.2.1" || ![80, 443].includes(port),
  };
  assert.equal(await check(env(), options), 0);
  assert.equal(lines.length, 14);
  assert.equal(lines.filter((line) => line.endsWith("確認できた")).length, 12);
  assert.equal(lines.filter((line) => line.endsWith("ここでは確かめられない")).length, 2);
  assert.equal(seen.length, 11);
  for (const [url, init] of seen) {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
    if (url.startsWith(access)) continue;
    assert.ok(url.startsWith("https://finance.example.com/"));
    assert.equal(seen.filter(([path]) => path === url).length, 2);
  }
  assert.equal(
    seen.filter(
      ([, init]) =>
        init.headers?.["Cf-Access-Jwt-Assertion"] &&
        init.headers["Cf-Access-Authenticated-User-Email"],
    ).length,
    5,
  );
  lines.length = 0;
  assert.equal(
    await check(env(), {
      ...options,
      request: async () => new Response(null, { status: 403 }),
      probe: async () => {
        throw new Error("timeout");
      },
    }),
    0,
  );
  assert.equal(lines.filter((line) => line.includes("ここでは確かめられない")).length, 12);
  for (const change of [
    { local: async () => 200 },
    { probe: async () => true },
    { request: async () => new Response("page") },
    {
      request: async () =>
        new Response("{}", {
          status: 401,
          headers: { "content-type": "application/problem+json" },
        }),
    },
    { request: async () => Response.redirect("https://other-team.cloudflareaccess.com/") },
    { request: async () => Response.redirect(access + "/other") },
  ]) {
    lines.length = 0;
    assert.equal(await check(env(), { ...options, ...change }), 1);
    assert.ok(lines.some((line) => line.includes("直すところがある")));
  }
  for (const change of [
    { BIND_ADDRESS: "0.0.0.0" },
    { COMPOSE_PROFILES: "api" },
    { COMPOSE_PROFILES: "cloudflare,api" },
  ])
    assert.equal(await check({ ...env(), ...change }, options), 1);
});

const postgres = "PGHOST PGUSER PGDATABASE PGPASSWORD";
const unusedData = "/var/lib/postgresql/data:ro,size=1m";
const runtimeVolumes = "releases:/releases:ro documents:/storage ./certs:/certs:ro";
const words = (value) => value.trim().split(/\s+/).filter(Boolean).sort();

test("compose limits each service to its declared networks, environment, mounts and capabilities", () => {
  const config = load(read("compose.yaml"));
  assert.equal(config["x-app-env"], undefined);
  assert.deepEqual(config.networks, { front: {}, db: { internal: true }, outside: {} });
  const limits = {
    // Network, environment names, mounts (including :ro), tmpfs, added capability.
    setup: ["front", "", ".:/project ./setup.mjs:/setup.mjs:ro", "", ""],
    prepare: [
      "none",
      "FINANCE_UID FINANCE_GID MODE LOGIN APP_ENV REQUIRED OWNER ACCESS BIND_ADDRESS CADDY_SITE DOMAIN OIDC HANDOFF",
      "releases:/releases documents:/storage own:/own",
      "",
      "CHOWN",
    ],
    db: [
      "db",
      "POSTGRES_USER POSTGRES_DB POSTGRES_PASSWORD",
      "postgres:/var/lib/postgresql/data",
      "/var/run/postgresql:size=1m,mode=1777",
      "",
    ],
    "own-build": [
      "none",
      "",
      "./apps/web/own:/source/own:ro ./own-dist:/own-dist",
      "/tmp:size=64m,mode=1777 " + unusedData,
      "",
    ],
    migrate: [
      "db",
      postgres +
        " HOME NIHO_FINANCE_DATABASE_NAME DATABASE_URL NIHO_FINANCE_APP_DATABASE_URL OWN_DATABASE_URL",
      "./backups:/backups ./apps/web/own:/source/own:ro ./own-dist:/own-dist:ro releases:/releases documents:/storage own:/own",
      "/tmp:size=64m,mode=1777 " + unusedData,
      "",
    ],
    own: [
      "none",
      "NODE_ENV NIHO_FINANCE_OWN_CONTAINER NIHO_FINANCE_OWN_SOCKET",
      "own:/own:ro socket:/sock",
      "",
      "",
    ],
    app: [
      "front db",
      `NODE_ENV NEXT_TELEMETRY_DISABLED CHECKPOINT_DISABLE NODE_EXTRA_CA_CERTS
       NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS NIHO_FINANCE_DATABASE_NAME HOSTNAME PORT DATABASE_URL
       NIHO_FINANCE_ENV NIHO_FINANCE_PERSONAL_DATA_KEYS NIHO_FINANCE_STORAGE NIHO_FINANCE_STORAGE_DIR
       NIHO_FINANCE_UPLOAD_SECRET NODE_OPTIONS NIHO_FINANCE_SELF_HOSTED_TICK NIHO_FINANCE_JOB_TOKEN
       NIHO_FINANCE_BACKUP_DIR NIHO_FINANCE_BACKUP_STATUS_DIR OWN_DATABASE_URL NIHO_FINANCE_OWN_DIR NIHO_FINANCE_OWN_SOCKET
       NIHO_FINANCE_APP_URL NIHO_FINANCE_FIRST_OWNER NIHO_FINANCE_ACCESS_TEAM NIHO_FINANCE_ACCESS_AUDIENCE
       NIHO_FINANCE_OIDC_ISSUER NIHO_FINANCE_OIDC_CLIENT_ID NIHO_FINANCE_OIDC_CLIENT_SECRET
       NIHO_FINANCE_OIDC_EMAIL_CLAIM NIHO_FINANCE_OIDC_NAME
       NIHO_FINANCE_HANDOFF_SECRET NIHO_FINANCE_HANDOFF_SYSTEM_URL`,
      runtimeVolumes + " own:/own:ro socket:/sock:ro",
      "/tmp:size=64m,mode=1777",
      "",
    ],
    api: [
      "front db",
      `NODE_ENV NODE_EXTRA_CA_CERTS NIHO_FINANCE_DATABASE_NAME DATABASE_URL NIHO_FINANCE_ENV
       NIHO_FINANCE_STORAGE NIHO_FINANCE_STORAGE_DIR SERVICE NIHO_FINANCE_ACCESS_TEAM
       NIHO_FINANCE_ACCESS_API_AUDIENCE NODE_OPTIONS`,
      runtimeVolumes,
      "",
      "",
    ],
    backup: [
      "db",
      postgres,
      "./backups:/backups documents:/storage releases:/releases:ro",
      "/tmp:size=1m,mode=1777 " + unusedData,
      "",
    ],
    offsite: [
      "outside",
      "NODE_OPTIONS NODE_EXTRA_CA_CERTS",
      "./backups:/backups:ro documents:/storage .:/project:ro releases:/releases:ro ./certs:/certs:ro",
      "/tmp:size=1m,mode=1777",
      "",
    ],
    "offsite-fetch": [
      "outside",
      "NODE_EXTRA_CA_CERTS",
      ".:/project ./backups:/backups ./certs:/certs:ro",
      unusedData,
      "",
    ],
    "offsite-setup": [
      "outside",
      "NODE_EXTRA_CA_CERTS",
      ".:/project documents:/storage ./certs:/certs:ro",
      unusedData,
      "",
    ],
    restore: [
      "db",
      postgres,
      "./backups:/backups documents:/storage ./backup.sh:/backup.sh:ro",
      unusedData,
      "",
    ],
    cloudflared: ["front", "TUNNEL_TOKEN", "", "", ""],
    proxy: [
      "front",
      "SITE DOMAIN COMPOSE_PROFILES XDG_DATA_HOME XDG_CONFIG_HOME",
      "./Caddyfile:/etc/caddy/Caddyfile:ro ./.caddy:/state",
      "/data:ro,size=1m /config:ro,size=1m",
      "NET_BIND_SERVICE",
    ],
  };
  const { services } = config;
  assert.deepEqual(Object.keys(services).sort(), Object.keys(limits).sort());
  for (const [name, service] of Object.entries(services)) {
    const [networks, environment, volumes, tmpfs, capabilities] = limits[name];
    assert.deepEqual(service.networks ?? [service.network_mode], networks.split(" "), name);
    assert.deepEqual(Object.keys(service.environment ?? {}).sort(), words(environment), name);
    assert.deepEqual([...(service.volumes ?? [])].sort(), words(volumes), name);
    assert.deepEqual([...(service.tmpfs ?? [])].sort(), words(tmpfs), name);
    assert.deepEqual(service.cap_add ?? [], words(capabilities), name);
    assert.deepEqual(service.cap_drop, ["ALL"], name);
    assert.deepEqual(service.security_opt, ["no-new-privileges:true"], name);
    assert.equal(service.read_only, true, name);
    assert.equal(service.privileged ?? false, false, name);
    assert.equal(service.env_file, undefined, name);
    assert.equal(service.devices, undefined, name);
    assert.equal(service.volumes_from, undefined, name);
    assert.equal(service.secrets, undefined, name);
  }
  assert.deepEqual(services["own-build"].profiles, ["tools"]);
  assert.equal(services["own-build"].image, services.migrate.image);
  assert.equal(services.own.user, "61086:61086");
  assert.equal(services.own.init, true);
  assert.equal(services.own.mem_limit, "384m");
  assert.equal(services.own.pids_limit, 128);
  assert.equal(services.own.cpus, 1);
  assert.equal(services.own.environment.NIHO_FINANCE_OWN_CONTAINER, "1");
  assert.equal(
    services.own.environment.NIHO_FINANCE_OWN_SOCKET,
    services.app.environment.NIHO_FINANCE_OWN_SOCKET,
  );
  assert.deepEqual(config.volumes.socket, {
    driver: "local",
    driver_opts: { type: "tmpfs", device: "tmpfs", o: "size=1m,uid=61086,gid=61086,mode=0755" },
  });
  assert.equal(services.app.pids_limit, 256);
  assert.equal(services.api.pids_limit, 128);
});

test("only the intended services receive each secret via Compose environment values", () => {
  const { services } = load(read("compose.yaml"));
  const recipients = {
    DB_PASSWORD: ["backup", "db", "migrate", "restore"],
    APP_PASSWORD: ["api", "app", "migrate"],
    OWN_PASSWORD: ["app", "migrate"],
    NIHO_FINANCE_PERSONAL_DATA_KEYS: ["app"],
    NIHO_FINANCE_JOB_TOKEN: ["app"],
    NIHO_FINANCE_UPLOAD_SECRET: ["app"],
    NIHO_FINANCE_OIDC_CLIENT_SECRET: ["app"],
    NIHO_FINANCE_HANDOFF_SECRET: ["app"],
    TUNNEL_TOKEN: ["cloudflared"],
  };
  const actual = {};
  for (const [name, service] of Object.entries(services)) {
    for (const [key, value] of Object.entries(service.environment ?? {})) {
      const inputs = [...value.matchAll(/\$\{(\w+)([^}]*)\}|\$(\w+)/g)];
      if (/PASSWORD|KEY|TOKEN|SECRET/.test(key)) assert.equal(inputs.length, 1, key);
      for (const [, braced, expansion, bare] of inputs) {
        const variable = braced ?? bare;
        if (!/PASSWORD|KEY|TOKEN|SECRET/.test(variable)) continue;
        // prepare receives a presence bit, never the value. Offsite reads /project/.env.
        if (name === "prepare" && expansion === ":+1") continue;
        actual[variable] ??= [];
        if (!actual[variable].includes(name)) actual[variable].push(name);
      }
    }
  }
  for (const names of Object.values(actual)) names.sort();
  assert.deepEqual(actual, recipients);
});

test("Caddy のホスト、道と転送先を固定する", () => {
  const rules = read("Caddyfile")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) =>
      /^(?:\S+ \{$|@\w+ (?:path|expression) |handle |respond |reverse_proxy )/.test(line),
    );
  assert.deepEqual(rules, [
    ":2016 {",
    "respond /health 200",
    "{$SITE} {",
    "@jobs path /api/jobs /api/jobs/*",
    "@api path /api/v1 /api/v1/*",
    "handle @jobs {",
    "respond 404",
    "handle @api {",
    "@enabled expression `'{$COMPOSE_PROFILES}'.matches('(^|,) *api *(,|$)')`",
    "handle @enabled {",
    "reverse_proxy api:8080 {",
    "handle {",
    "respond 404",
    "handle {",
    "@cloudflare expression `'{$COMPOSE_PROFILES}'.matches('(^|,) *cloudflare *(,|$)')`",
    "reverse_proxy app:8080 {",
  ]);
});

test("compose publishes only Caddy and waits for successful migration", () => {
  const { services } = load(read("compose.yaml"));
  for (const [name, service] of Object.entries(services)) {
    assert.equal(Boolean(service.ports), name === "proxy");
    if (name === "prepare") {
      assert.equal(service.network_mode, "none");
      assert.equal(service.restart, "no");
      continue;
    }
    assert.equal(service.network_mode, ["own", "own-build"].includes(name) ? "none" : undefined);
    assert.ok(!service.depends_on?.own);
    assert.ok(service.mem_limit && service.healthcheck && !service.user.startsWith("0"));
    assert.equal(
      service.restart,
      ["setup", "own-build", "restore", "migrate", "offsite-setup", "offsite-fetch"].includes(name)
        ? "no"
        : "unless-stopped",
    );
  }
  for (const name of ["app", "api", "backup", "offsite"]) {
    assert.equal(services[name].depends_on.migrate.condition, "service_completed_successfully");
  }
  assert.equal(services.app.image, services.api.image);
  const { cloudflared, proxy, api, prepare } = services;
  assert.deepEqual(api.profiles, ["api"]);
  assert.deepEqual(cloudflared.profiles, ["cloudflare"]);
  assert.equal(cloudflared.image, "cloudflare/cloudflared:2026.12.2");
  assert.deepEqual(cloudflared.command, [
    "tunnel",
    "--no-autoupdate",
    "--metrics",
    "127.0.0.1:2000",
    "run",
  ]);
  assert.deepEqual(cloudflared.healthcheck.test, [
    "CMD",
    "cloudflared",
    "tunnel",
    "--metrics",
    "127.0.0.1:2000",
    "ready",
  ]);
  assert.equal(cloudflared.mem_limit, "128m");
  assert.deepEqual(cloudflared.environment, { TUNNEL_TOKEN: "${TUNNEL_TOKEN:-}" });
  assert.match(prepare.environment.ACCESS, /\$\{TUNNEL_TOKEN:\+1\}/);
  for (const [name, service] of Object.entries(services)) {
    if (!["prepare", "cloudflared"].includes(name))
      assert.doesNotMatch(JSON.stringify(service), /TUNNEL_TOKEN/);
  }
  assert.deepEqual(proxy.ports, [
    "${BIND_ADDRESS:-127.0.0.1}:80:80",
    "${BIND_ADDRESS:-127.0.0.1}:443:443",
  ]);
  assert.match(proxy.environment.SITE, /CADDY_SITE/);
  assert.match(read("Caddyfile"), /header_up Host \{\$DOMAIN\}/);
  assert.match(read("Caddyfile"), /header_up X-Forwarded-Host \{\$DOMAIN\}/);
  assert.deepEqual(services.offsite.profiles, ["offsite"]);
  assert.equal(services["offsite-fetch"].depends_on, undefined);
  assert.equal(services["offsite-fetch"].image, services.migrate.image);
  assert.ok(services["offsite-setup"].volumes.includes("documents:/storage"));
  const { environment, volumes } = services.app;
  assert.equal(
    environment.NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS,
    "${NIHO_FINANCE_WEBHOOK_PRIVATE_HOSTS:-}",
  );
  assert.equal(environment.NODE_EXTRA_CA_CERTS, "${NODE_EXTRA_CA_CERTS:-}");
  assert.ok(volumes.includes("./certs:/certs:ro"));
  assert.equal(environment.NIHO_FINANCE_SELF_HOSTED_TICK, "1");
  assert.equal(environment.NIHO_FINANCE_BACKUP_DIR, "/storage/exports");
  assert.ok(environment.NIHO_FINANCE_JOB_TOKEN);
  assert.ok(!services.api.environment.NIHO_FINANCE_JOB_TOKEN);
  assert.equal(services.db.depends_on.prepare.condition, "service_completed_successfully");
  assert.deepEqual(services.migrate.build, { context: "." });
  assert.equal(services.migrate.image, "@IMAGE@");
  assert.doesNotMatch(read("Dockerfile"), /READY|FINANCE_UID|FINANCE_GID/);
  assert.match(read("Caddyfile"), /respond 404/);
  assert.match(read(".dockerignore"), /^\.env$/m);
  assert.match(read(".dockerignore"), /^offsite-key\.txt$/m);
});

test(
  "startup checks the setup flags before assigning the shared volumes",
  { skip: process.platform === "win32" },
  (t) => {
    const { run, env } = fixture(t);
    const { prepare } = load(read("compose.yaml")).services;
    const script = prepare.entrypoint[2].replaceAll("$$", "$").replace("chown ", "echo ");
    const flags = (settings) =>
      Object.fromEntries(
        Object.entries(prepare.environment).map(([key, value]) => [
          key,
          value.replace(/\$\{(\w+):([+-])([^}]*)\}/g, (_, name, op, fallback) =>
            op === "+" ? (settings[name] ? fallback : "") : settings[name] || fallback,
          ),
        ]),
      );
    const check = (settings) =>
      execFileSync("bash", ["-ec", script], {
        env: flags(settings),
        encoding: "utf8",
        stdio: "pipe",
      });
    assert.throws(() => check({}), /先に setup を動かす/);
    run(["--yes"]);
    assert.match(check(env()), /\/releases \/storage \/own/);
    for (const key of ["FINANCE_UID", "FINANCE_GID"])
      assert.throws(() => check({ ...env(), [key]: "61086" }), /利用者番号が重なっています/);
    run([...company, ...handoff]);
    assert.match(check(env()), /\/releases \/storage/);
    assert.throws(() => check({ ...env(), NIHO_FINANCE_JOB_TOKEN: "" }), /先に setup を動かす/);
    assert.throws(() => check({ ...env(), NIHO_FINANCE_FIRST_OWNER: "" }), /先に setup を動かす/);
    assert.throws(() => check({ ...env(), NIHO_FINANCE_ENV: "local" }), /先に setup を動かす/);
    const combined = {
      ...env(),
      LOGIN: "google+handoff",
      NIHO_FINANCE_OIDC_ISSUER: "issuer",
      NIHO_FINANCE_OIDC_CLIENT_ID: "id",
      NIHO_FINANCE_OIDC_CLIENT_SECRET: "secret",
    };
    assert.match(check(combined), /\/releases \/storage/);
    assert.throws(
      () => check({ ...combined, NIHO_FINANCE_OIDC_CLIENT_ID: "" }),
      /先に setup を動かす/,
    );
    const access = {
      ...env(),
      LOGIN: "cloudflare",
      BIND_ADDRESS: "127.0.0.1",
      CADDY_SITE: "http://finance.example.com",
      NIHO_FINANCE_ACCESS_TEAM: "example-team",
      NIHO_FINANCE_ACCESS_AUDIENCE: audience,
      TUNNEL_TOKEN: "example",
    };
    assert.match(check(access), /\/releases \/storage/);
    for (const key of [
      "NIHO_FINANCE_FIRST_OWNER",
      "NIHO_FINANCE_ACCESS_TEAM",
      "NIHO_FINANCE_ACCESS_AUDIENCE",
      "TUNNEL_TOKEN",
    ])
      assert.throws(() => check({ ...access, [key]: "" }), /先に setup を動かす/);
    assert.throws(() => check({ ...access, BIND_ADDRESS: "0.0.0.0" }), /先に setup を動かす/);
    assert.match(check({ ...env(), FINANCE_UID: "2000", FINANCE_GID: "3000" }), /2000:3000/);
  },
);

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
