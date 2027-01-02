import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { connect, isIP } from "node:net";
import { createInterface } from "node:readline";
import { parseArgs, parseEnv } from "node:util";

const options = Object.fromEntries(
  [
    "mode",
    "domain",
    "owner",
    "login",
    "team",
    "audience",
    "tunnel-token-file",
    "api",
    "api-audience",
    "tenant",
    "issuer",
    "client-id",
    "client-secret-file",
    "system-url",
    "email-claim",
  ].map((key) => [key, { type: "string" }]),
);
const domain = (s) =>
  s?.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(s);
const email = (s) =>
  s.length <= 254 &&
  /^[a-z0-9_%+-]+(?:\.[a-z0-9_%+-]+)*@/i.test(s) &&
  s.split("@").length === 2 &&
  domain(s.split("@")[1]);
const https = (s) => {
  const url = URL.parse(s);
  return (
    s.startsWith("https://") &&
    url?.protocol === "https:" &&
    domain(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.hash &&
    !/[\\\s]/.test(s)
  );
};
const issuer = (s) =>
  https(s) && !/[?#]|\/(?:common|organizations|consumers)(?:\/|$)|(?:%7b|\{)tenantid/i.test(s);
const tenant = (s) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s);
const validText = (s) => Boolean(s) && !/[\r\n\0'\\]/.test(s);
const secret = () => randomBytes(32).toString("hex");

const validTeam = (s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s);
const validAudience = (s) => /^[a-zA-Z0-9]{64}$/.test(s);
const profilesOf = (env) =>
  (env.COMPOSE_PROFILES ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

function secretFile(file, label) {
  if (!/^\.env\.[a-z0-9_-]+$/i.test(file))
    throw new Error("秘密のファイル名は .env.client のように指定してください");
  const value = readFileSync(file, "utf8").trim();
  if (!validText(value)) throw new Error(label + "を確認してください");
  return value;
}

function personalKey() {
  let key;
  do key = randomBytes(32).toString("base64url");
  while (!/^[a-z0-9]+$/i.test(key));
  return JSON.stringify({ active: "initial", keys: { initial: key } });
}

export async function setup(args, input = process.stdin, output = process.stdout) {
  const { values } = parseArgs({ args, options: { ...options, yes: { type: "boolean" } } });
  const existing = existsSync(".env");
  const previous = existing ? parseEnv(readFileSync(".env", "utf8")) : {};
  const env = { ...previous };
  const reader = createInterface({ input, terminal: false });
  const lines = reader[Symbol.asyncIterator]();
  const print = (s) => output.write(s + "\n");
  async function ask(key, label, fallback, valid, hidden = false) {
    const provided = values[key];
    while (true) {
      let answer = provided ?? fallback;
      if (provided === undefined && !values.yes) {
        output.write(label + (fallback ? " [" + (hidden ? "登録済み" : fallback) + "]" : "") + " ");
        if (hidden && input.isTTY) input.setRawMode(true);
        try {
          const line = await lines.next();
          if (line.done) throw new Error("入力が終了しました");
          answer = line.value.trim() || fallback;
        } finally {
          if (hidden && input.isTTY) {
            input.setRawMode(false);
            print("");
          }
        }
      }
      if (answer !== undefined && validText(answer) && valid(answer)) return answer;
      const message = label + "を確認してください";
      if (provided !== undefined || values.yes) throw new Error(message);
      print(message);
    }
  }
  const choice =
    (...names) =>
    (s) =>
      names.includes(s);
  try {
    const mode = await ask(
      "mode",
      "この PC で試す（local）／会社で使う（company）",
      previous.MODE ?? "local",
      choice("local", "company"),
    );
    const company = mode === "company";
    const host = company
      ? await ask("domain", "ドメイン（例 finance.example.com）", previous.DOMAIN, domain)
      : "localhost";
    const origin = (company ? "https://" : "http://") + host;
    const owner = company
      ? await ask("owner", "最初の管理者のメール", previous.NIHO_FINANCE_FIRST_OWNER, email)
      : "";
    const login = company
      ? await ask(
          "login",
          "ログイン（cloudflare / google / microsoft / oidc / handoff / google+handoff / microsoft+handoff / oidc+handoff）",
          previous.LOGIN || "cloudflare",
          (s) => /^(?:(?:google|microsoft|oidc)(?:\+handoff)?|handoff|cloudflare)$/.test(s),
        )
      : "";
    const provider = login.split("+")[0];
    const cloudflare = login === "cloudflare";
    const oidc = company && !cloudflare && provider !== "handoff";
    const same = previous.LOGIN?.split("+")[0] === provider;
    const handoff = login.endsWith("handoff");
    let source = "",
      id = "",
      clientSecret = "",
      claim = "";
    if (oidc) {
      print("戻り先 URL " + origin + "/sign-in/callback");
      if (provider === "google") source = "https://accounts.google.com";
      else if (provider === "microsoft") {
        const directory = await ask(
          "tenant",
          "ディレクトリのテナント ID",
          same ? previous.NIHO_FINANCE_OIDC_ISSUER?.split("/")[3] : "",
          tenant,
        );
        source = "https://login.microsoftonline.com/" + directory + "/v2.0";
        claim = await ask(
          "email-claim",
          "メールの項目（email / preferred_username）",
          (same && previous.NIHO_FINANCE_OIDC_EMAIL_CLAIM) || "email",
          choice("email", "preferred_username"),
        );
      } else
        source = await ask(
          "issuer",
          "発行元の URL（https://）",
          same ? previous.NIHO_FINANCE_OIDC_ISSUER : "",
          issuer,
        );
      id = await ask(
        "client-id",
        "クライアント ID",
        same ? previous.NIHO_FINANCE_OIDC_CLIENT_ID : "",
        (s) => !/\s/.test(s),
      );
      if (values["client-secret-file"]) {
        clientSecret = secretFile(values["client-secret-file"], "クライアントの秘密");
      } else {
        clientSecret = await ask(
          "client-secret",
          "クライアントの秘密",
          same ? previous.NIHO_FINANCE_OIDC_CLIENT_SECRET : "",
          () => true,
          true,
        );
      }
    }
    const system = handoff
      ? await ask(
          "system-url",
          "引き継ぎ元の URL（https://）",
          previous.NIHO_FINANCE_HANDOFF_SYSTEM_URL,
          https,
        )
      : "";
    let team = "",
      audience = "",
      tunnel = "",
      apiAudience = "";
    if (cloudflare) {
      if (
        ["tenant", "issuer", "client-id", "client-secret-file", "system-url", "email-claim"].some(
          (k) => values[k] !== undefined,
        )
      )
        throw new Error("ログインの設定を確認してください");
      team = await ask("team", "チーム名", previous.NIHO_FINANCE_ACCESS_TEAM, validTeam);
      audience = await ask(
        "audience",
        "画面の AUD",
        previous.NIHO_FINANCE_ACCESS_AUDIENCE,
        validAudience,
      );
      tunnel =
        values["tunnel-token-file"] !== undefined
          ? secretFile(values["tunnel-token-file"], "トンネルのトークン")
          : await ask(
              "tunnel-token",
              "トンネルのトークン",
              previous.TUNNEL_TOKEN,
              () => true,
              true,
            );
    }
    const profiles = profilesOf(previous);
    const api =
      (await ask(
        "api",
        "API を使う（yes / no）",
        profiles.includes("api") ? "yes" : "no",
        choice("yes", "no"),
      )) === "yes";
    if (cloudflare && api) {
      apiAudience = await ask(
        "api-audience",
        "API の AUD",
        previous.NIHO_FINANCE_ACCESS_API_AUDIENCE,
        (s) => validAudience(s) && s !== audience,
      );
    } else if (
      values["api-audience"] !== undefined ||
      (!cloudflare &&
        ["team", "audience", "tunnel-token-file"].some((k) => values[k] !== undefined))
    ) {
      throw new Error("ログインの設定を確認してください");
    }
    for (const [name, enabled] of [
      ["cloudflare", cloudflare],
      ["api", api],
    ]) {
      if (enabled && !profiles.includes(name)) profiles.push(name);
      if (!enabled && profiles.includes(name)) profiles.splice(profiles.indexOf(name), 1);
    }
    if (profiles.length) env.COMPOSE_PROFILES = profiles.join(",");
    else delete env.COMPOSE_PROFILES;
    for (const key of [
      "DB_PASSWORD",
      "APP_PASSWORD",
      "OWN_PASSWORD",
      "NIHO_FINANCE_JOB_TOKEN",
      "NIHO_FINANCE_UPLOAD_SECRET",
      "HANDOFF_KEY",
    ]) {
      if (!existing) env[key] = secret();
      if (!/^[a-z0-9]{32,}$/i.test(env[key])) throw new Error(key + " を控えから戻してください");
    }
    if (!existing) env.NIHO_FINANCE_PERSONAL_DATA_KEYS = personalKey();
    if (!env.NIHO_FINANCE_PERSONAL_DATA_KEYS)
      throw new Error("個人情報の鍵を控えから戻してください");
    Object.assign(env, {
      FINANCE_UID: String(process.getuid?.() ?? 1000),
      FINANCE_GID: String(process.getgid?.() ?? 1000),
      MODE: mode,
      DOMAIN: host,
      LOGIN: login,
      BIND_ADDRESS: company && !cloudflare ? "0.0.0.0" : "127.0.0.1",
      CADDY_SITE: cloudflare ? "http://" + host : origin,
      NIHO_FINANCE_ACCESS_TEAM: team,
      NIHO_FINANCE_ACCESS_AUDIENCE: audience,
      NIHO_FINANCE_ACCESS_API_AUDIENCE: apiAudience,
      TUNNEL_TOKEN: tunnel,
      NIHO_FINANCE_ENV: company ? "prod" : "local",
      NIHO_FINANCE_APP_URL: origin,
      NIHO_FINANCE_FIRST_OWNER: owner.toLowerCase(),
      NIHO_FINANCE_OIDC_ISSUER: source,
      NIHO_FINANCE_OIDC_CLIENT_ID: id,
      NIHO_FINANCE_OIDC_CLIENT_SECRET: clientSecret,
      NIHO_FINANCE_OIDC_EMAIL_CLAIM: claim,
      NIHO_FINANCE_OIDC_NAME: oidc
        ? { google: "Google", microsoft: "Microsoft", oidc: "OpenID Connect" }[provider]
        : "",
      NIHO_FINANCE_HANDOFF_SECRET: handoff ? env.HANDOFF_KEY : "",
      NIHO_FINANCE_HANDOFF_SYSTEM_URL: system,
    });
    if (cloudflare) {
      env.NIHO_FINANCE_IAP_AUDIENCE = "";
      env.NIHO_FINANCE_EMBED_ORIGINS = "";
    }
    for (const folder of ["backups", "certs", ".caddy", "own-dist", "apps/web/own"])
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = ".env." + process.pid;
    const content = Object.entries(env)
      .map(([key, value]) => key + "='" + value.replaceAll("'", "\\'") + "'\n")
      .join("");
    writeFileSync(file, content, { flag: "wx", mode: 0o600 });
    try {
      renameSync(file, ".env");
    } finally {
      rmSync(file, { force: true });
    }
    print("docker compose up -d");
  } finally {
    reader.close();
  }
}

const timeout = () => AbortSignal.timeout(10_000);

function direct(host) {
  return new Promise((resolve, reject) => {
    const req = httpRequest("http://proxy:80/", { headers: { host }, signal: timeout() }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
}

function portOpen(host, port) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, signal: timeout() });
    socket.on("error", (error) => (error.code === "ECONNREFUSED" ? resolve(false) : reject(error)));
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
  });
}

export async function check(
  env,
  { request = fetch, local = direct, probe = portOpen, print = console.log } = {},
) {
  if (env.LOGIN !== "cloudflare") {
    print("Cloudflare Access を使う設定ではありません");
    return 0;
  }
  let failed = false;
  async function report(label, test) {
    let result;
    try {
      result = await test();
    } catch {
      result = undefined;
    }
    if (result === false) failed = true;
    print(
      label +
        " " +
        (result === true
          ? "確認できた"
          : result === false
            ? "直すところがある"
            : "ここでは確かめられない"),
    );
  }
  const host = env.DOMAIN;
  const origin = "https://" + host;
  const team = env.NIHO_FINANCE_ACCESS_TEAM;
  const audience = env.NIHO_FINANCE_ACCESS_AUDIENCE;
  const apiAudience = env.NIHO_FINANCE_ACCESS_API_AUDIENCE;
  const profiles = profilesOf(env);
  const access = `https://${team}.cloudflareaccess.com`;
  const settings =
    env.MODE === "company" &&
    env.NIHO_FINANCE_ENV === "prod" &&
    domain(host) &&
    env.NIHO_FINANCE_APP_URL === origin &&
    env.CADDY_SITE === "http://" + host &&
    env.BIND_ADDRESS === "127.0.0.1" &&
    profiles.includes("cloudflare") &&
    validTeam(team) &&
    validAudience(audience) &&
    email(env.NIHO_FINANCE_FIRST_OWNER ?? "") &&
    validText(env.TUNNEL_TOKEN) &&
    (profiles.includes("api")
      ? validAudience(apiAudience) && apiAudience !== audience
      : !apiAudience) &&
    !Object.keys(env).some(
      (key) => /^NIHO_FINANCE_(OIDC_|HANDOFF_|IAP_AUDIENCE$|EMBED_ORIGINS$)/.test(key) && env[key],
    );
  await report("設定と公開先", () => settings);
  const get = (url, headers) => request(url, { headers, redirect: "manual", signal: timeout() });
  for (const path of [
    "/",
    "/branding/logo",
    "/_next/static/missing.js",
    "/api/health",
    "/api/v1/openapi.json",
  ]) {
    for (const fake of [false, true]) {
      await report(path + (fake ? " 偽の見出し" : " ログインなし"), async () => {
        if (!domain(host) || !validTeam(team)) return;
        const response = await get(
          origin + path,
          fake
            ? {
                "Cf-Access-Jwt-Assertion": "invalid",
                "Cf-Access-Authenticated-User-Email": "owner@example.com",
              }
            : {},
        );
        await response.body?.cancel();
        // The API's own refusal means that Access let the request through. Any other refusal can
        // come from Access or from something else in front of it.
        if ([401, 403].includes(response.status))
          return response.headers.get("content-type")?.includes("application/problem+json")
            ? false
            : undefined;
        const target = URL.parse(response.headers.get("location") ?? "");
        return (
          [301, 302, 303, 307, 308].includes(response.status) &&
          target?.origin === access &&
          target.pathname.startsWith("/cdn-cgi/access/login/" + host) &&
          !target.username &&
          !target.password
        );
      });
    }
  }
  await report("画面への直接の接続", async () =>
    domain(host) ? (await local(host)) === 401 : undefined,
  );
  let ip;
  try {
    if (validTeam(team)) {
      const response = await get(access + "/cdn-cgi/trace");
      if (response.ok) ip = (await response.text()).match(/^ip=(.+)$/m)?.[1];
      else await response.body?.cancel();
    }
  } catch {
    ip = undefined;
  }
  for (const port of [80, 443]) {
    await report("公開の番号の " + port + " 番", async () =>
      // A refusal only says that it is closed from here, and only for this address.
      isIP(ip) && (await probe(ip, port)) ? false : undefined,
    );
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === import.meta.filename) {
  const args = process.argv.slice(2);
  const run = async () => {
    if (args.length === 1 && args[0] === "check") {
      process.exitCode = await check(
        existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {},
      );
    } else await setup(args);
  };
  await run().catch((error) => {
    console.error(error.code ? "引数とファイルの権限を確認してください" : error.message);
    process.exitCode = 1;
  });
}
