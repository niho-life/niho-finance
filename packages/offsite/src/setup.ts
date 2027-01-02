import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { parseArgs, parseEnv } from "node:util";
import { Decrypter, generateX25519Identity, identityToRecipient } from "age-encryption";
import { initial, load, keyFile, save, writeStatus, type Paths } from "./send.ts";
import { encrypter } from "./upload.ts";
import { destination, Failed, Notice, Storage } from "./storage.ts";
import { restore } from "./restore.ts";

const fields = [
  ["endpoint", "エンドポイント（https://）"],
  ["region", "リージョン"],
  ["bucket", "バケット"],
  ["access-key", "アクセスキー"],
  ["secret-key", "秘密のキー"],
] as const;
const options = {
  endpoint: { type: "string" },
  region: { type: "string" },
  bucket: { type: "string" },
  "access-key": { type: "string" },
  "secret-key-file": { type: "string" },
  confirm: { type: "boolean" },
  domain: { type: "string" },
  "key-file": { type: "string" },
  off: { type: "boolean" },
  yes: { type: "boolean" },
} as const;

function readKey(file: string) {
  const lines = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim());
  const identity = lines.find((line) => line.startsWith("AGE-SECRET-KEY-1")) ?? "";
  const location = (key: string) =>
    lines
      .find((line) => line.startsWith("# " + key + ":"))
      ?.split(":")
      .slice(1)
      .join(":")
      .trim();
  return { identity, location };
}

async function matches(identity: string, ciphertext: Uint8Array) {
  try {
    const age = new Decrypter();
    age.addIdentity(identity);
    return (await age.decrypt(ciphertext, "text")) === "check";
  } catch {
    return false;
  }
}

function update(content: string, profiles: string, config: Record<string, string>) {
  const remaining = content.replace(
    /^[ \t]*(?:export[ \t]+)?(?:OFFSITE_\w+|COMPOSE_PROFILES)[ \t]*=[^\r\n]*(?:\r?\n|$)/gm,
    "",
  );
  if (profiles) config.COMPOSE_PROFILES = profiles;
  const values = Object.entries(config)
    .map(([key, value]) => key + "='" + value + "'\n")
    .join("");
  return remaining + (values && remaining && !remaining.endsWith("\n") ? "\n" : "") + values;
}

export async function configure(
  command: "setup" | "fetch",
  args: string[],
  dirs: Paths,
  request = fetch,
  input: Readable & Partial<Pick<typeof process.stdin, "isTTY" | "setRawMode">> = process.stdin,
  output: Writable = process.stdout,
) {
  const { values, positionals } = parseArgs({
    args,
    options,
    allowPositionals: command === "fetch",
  });
  if (positionals.length > 1 || (command === "fetch" && (values.off || values.confirm)))
    throw new Failed("settings");
  const path = dirs.project + "/.env";
  const content = command === "setup" && existsSync(path) ? readFileSync(path, "utf8") : "";
  const previous = parseEnv(content);
  if (command === "setup" && !previous.DOMAIN)
    throw new Notice("先に docker compose run --rm setup を実行してください");
  const file = dirs.project + "/" + keyFile;
  const reader = createInterface({ input, terminal: false });
  const lines = reader[Symbol.asyncIterator]();
  const print = (s: string) => output.write(s + "\n");
  async function ask(
    label: string,
    fallback = "",
    provided?: string,
    hidden = false,
    optional = false,
  ) {
    let answer = provided ?? fallback;
    if (provided === undefined && !values.yes) {
      output.write(label + (fallback ? " [" + (hidden ? "登録済み" : fallback) + "]" : "") + " ");
      if (hidden && input.isTTY) input.setRawMode?.(true);
      try {
        const line = await lines.next();
        if (line.done) throw new Failed("settings");
        answer = line.value.trim() || fallback;
      } finally {
        if (hidden && input.isTTY) {
          input.setRawMode?.(false);
          print("");
        }
      }
    }
    if ((!answer && !optional) || /[\r\n\0']/.test(answer)) throw new Failed("settings");
    return answer;
  }
  try {
    const profiles = (previous.COMPOSE_PROFILES ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p && p !== "offsite");
    if (command === "setup" && !values.confirm) {
      const choice = values.off
        ? "off"
        : await ask(
            "外へ送る（on）／使わない（off）",
            "on",
            fields.some(([key]) => key !== "secret-key" && values[key]) ? "on" : undefined,
          );
      if (choice === "off") {
        save(path, update(content, profiles.join(","), {}));
        rmSync(dirs.status + "/offsite.json", { force: true });
        print("docker compose rm -sf offsite");
        print("docker compose up -d");
        return;
      }
      if (choice !== "on") throw new Failed("settings");
    }
    const confirm = async (recipientToCheck: string, ciphertext: Uint8Array) => {
      const provided = values["key-file"] && readKey(values["key-file"]).identity;
      for (;;) {
        const identity = await ask(
          "PC の復元の鍵（AGE-SECRET-KEY-1 で始まる行。空欄で後回し）",
          "",
          provided,
          true,
          true,
        );
        if (!identity && provided === undefined) return;
        if (await matches(identity, ciphertext)) {
          const state = load(dirs);
          if (parseEnv(readFileSync(path, "utf8")).OFFSITE_RECIPIENT !== recipientToCheck)
            throw new Notice("設定が変わりました。もう一度実行してください");
          rmSync(file, { force: true });
          writeStatus(dirs, { ...state, keyConfirmed: true, keyOnServer: false });
          print("復元の鍵を確認しました");
          return;
        }
        if (provided !== undefined) throw new Notice("復元の鍵を確認してください");
        print("復元の鍵が違います");
      }
    };
    if (values.confirm) {
      if (
        values.off ||
        !previous.COMPOSE_PROFILES?.split(",").some((p) => p.trim() === "offsite") ||
        !previous.OFFSITE_RECIPIENT
      )
        throw new Failed("settings");
      await confirm(
        previous.OFFSITE_RECIPIENT,
        await encrypter(previous.OFFSITE_RECIPIENT).encrypt("check"),
      );
      return;
    }
    const keyPath = values["key-file"] ?? (existsSync(file) ? file : undefined);
    const key = keyPath ? readKey(keyPath) : undefined;
    const domain =
      command === "setup"
        ? previous.DOMAIN
        : await ask("ドメイン", key?.location("prefix"), values.domain);
    const config: Record<string, string> = {};
    for (const [field, label] of fields) {
      const name = "OFFSITE_" + field.toUpperCase().replaceAll("-", "_");
      const secret = field === "secret-key";
      const provided = secret
        ? values["secret-key-file"] && readFileSync(values["secret-key-file"], "utf8").trim()
        : values[field];
      const fallback =
        command === "setup"
          ? previous[name]
          : field === "access-key" || secret
            ? ""
            : key?.location(field);
      config[name] = await ask(label, fallback, provided, secret);
    }
    const store = new Storage(domain!, destination(config), request);
    if (command === "fetch") {
      const identity = await ask("復元の鍵", "", key?.identity, true);
      const name = await restore(store, identity, dirs, positionals[0]);
      // The screens, and the tunnel to them, start only once the data is back.
      print("docker compose run --rm migrate");
      print("docker compose run --rm restore " + name);
      print("docker compose up -d");
      return;
    }
    let recipient = previous.OFFSITE_RECIPIENT;
    const identity = key?.identity ?? (recipient ? undefined : await generateX25519Identity());
    if (identity) {
      const derived = await identityToRecipient(identity).catch(() => {
        throw new Notice("復元の鍵を確認してください");
      });
      if (recipient && derived !== recipient) throw new Notice("復元の鍵を確認してください");
      recipient = derived;
    }
    if (!recipient) throw new Failed("settings");
    config.OFFSITE_RECIPIENT = recipient;
    const ciphertext = await encrypter(recipient).encrypt("check");
    const result = await store.check(Uint8Array.from(ciphertext)).catch((error) => {
      if (error instanceof Failed && error.reason === "denied") throw error;
      throw new Notice("置き場を確認できません。もう一度実行してください");
    });
    const protectedBackup = !result.remove && !result.overwrite && !result.list;
    if (protectedBackup) print("このサーバーからは消せない設定です");
    else {
      if (result.overwrite) print("上書きで控えを失います");
      if (result.list) print("控えの一覧を読める鍵です。一覧の権限を外してください");
      if (result.remove) print("このサーバーから控えを消せます");
      if (!values.yes && (await ask("このまま使いますか（yes / no）", "no")) !== "yes") return;
    }
    const { endpoint, region, bucket } = destination(config);
    const location = [
      "# endpoint: " + endpoint,
      "# region: " + region,
      "# bucket: " + bucket,
      "# prefix: " + domain,
    ].join("\n");
    if (identity) {
      const content = location + "\n" + identity + "\n";
      if (existsSync(file)) save(file, content);
      else writeFileSync(file, content, { mode: 0o600, flag: "wx" });
    }
    const current = load(dirs);
    const changed = Object.entries(config).some(([k, v]) => previous[k] !== v);
    const state = changed ? initial(dirs) : current;
    state.keyConfirmed = previous.OFFSITE_RECIPIENT === recipient && current.keyConfirmed;
    state.protected = protectedBackup;
    state.keyOnServer = existsSync(file);
    save(path, update(content, [...profiles, "offsite"].join(","), config));
    writeStatus(dirs, state);
    if (previous.OFFSITE_RECIPIENT)
      print("PC の offsite-key.txt の先頭を次の行に直してください\n" + location);
    if (state.keyOnServer) print("offsite-key.txt を PC に保存してください");
    print("docker compose up -d");
    if (!state.keyConfirmed) await confirm(recipient, ciphertext);
  } finally {
    reader.close();
  }
}
