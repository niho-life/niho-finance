import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { parseArgs, parseEnv } from "node:util";

const options = Object.fromEntries(
  [
    "mode",
    "domain",
    "owner",
    "login",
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
          "ログイン（google / microsoft / oidc / handoff / google+handoff / microsoft+handoff / oidc+handoff）",
          previous.LOGIN,
          (s) => /^(?:(?:google|microsoft|oidc)(?:\+handoff)?|handoff)$/.test(s),
        )
      : "";
    const provider = login.split("+")[0];
    const oidc = company && provider !== "handoff";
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
        if (!/^\.env\.[a-z0-9_-]+$/i.test(values["client-secret-file"]))
          throw new Error("秘密のファイル名は .env.client のように指定してください");
        clientSecret = readFileSync(values["client-secret-file"], "utf8").trim();
        if (!validText(clientSecret)) throw new Error("クライアントの秘密を確認してください");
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
      BIND_ADDRESS: company ? "0.0.0.0" : "127.0.0.1",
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
    for (const folder of ["backups", "certs", ".caddy"])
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
    print("docker compose up -d --build");
  } finally {
    reader.close();
  }
}

if (process.argv[1] === import.meta.filename) {
  await setup(process.argv.slice(2)).catch((error) => {
    console.error(error.code ? "引数とファイルの権限を確認してください" : error.message);
    process.exitCode = 1;
  });
}
