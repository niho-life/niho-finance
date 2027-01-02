import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { Readable, Writable } from "node:stream";
import { parseEnv } from "node:util";
import { identityToRecipient, generateX25519Identity } from "age-encryption";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { configure } from "../src/setup.ts";
import { sendOnce, keyFile } from "../src/send.ts";
import { sendBackup } from "@niho-finance/offsite";
import { destination, Storage } from "../src/storage.ts";
import { restore } from "../src/restore.ts";
import { s3 } from "./s3.ts";

let mock: Awaited<ReturnType<typeof s3>>;
let root: string;
let dirs: { project: string; status: string; backups: string };
let args: string[];
let log: string;
const domain = "example.test";
const name = "20270102-030000-daily-1.dump";
const prefix = domain + "/" + name;
const key = () => root + "/" + keyFile;
const identity = () =>
  read(key())
    .split("\n")
    .find((line) => line.startsWith("AGE-SECRET-KEY-1"))!;
const snapshot = (base = name) => {
  writeFileSync(dirs.backups + "/" + base + ".files", "example");
  writeFileSync(dirs.backups + "/" + base, "example");
};
const original = 'DOMAIN=example.test\nOTHER="a b" # keep\nCOMPOSE_PROFILES=other\n';
const read = (path: string) => readFileSync(path, "utf8");
const env = () => read(dirs.project + "/.env");
const status = () =>
  JSON.parse(read(dirs.status + "/offsite.json")) as {
    failedAt: string;
    failure: string;
    keyOnServer: boolean;
    protected: boolean;
    keyConfirmed: boolean;
  };
const run = (command: "setup" | "fetch", options: string[], input = "") =>
  configure(
    command,
    options,
    dirs,
    mock.request,
    Readable.from([input]),
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        log += chunk.toString();
        done();
      },
    }),
  );
const send = () =>
  sendOnce(dirs, mock.request, (message) => {
    log += message;
  });

beforeEach(() => {
  mock = s3();
  root = mkdtempSync(tmpdir() + "/offsite-");
  dirs = { project: root, status: root + "/status", backups: root + "/backups" };
  mkdirSync(dirs.backups);
  writeFileSync(root + "/.env", original);
  writeFileSync(root + "/secret", randomBytes(32).toString("hex"));
  args = [
    "--yes",
    "--endpoint",
    "https://example.com",
    "--bucket",
    "store",
    "--region",
    "test",
    "--access-key",
    randomBytes(8).toString("hex"),
    "--secret-key-file",
    root + "/secret",
  ];
  log = "";
});

it("times out a stalled GET but allows a longer download with progress", async () => {
  await run("setup", args);
  const config = destination(parseEnv(env()));
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const store = new Storage(domain, config, () =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            body = controller;
          },
        }),
      ),
    ),
  );
  vi.useFakeTimers();
  try {
    const reader = (await store.get("example", new AbortController().signal)).getReader();
    for (let i = 0; i < 3; i++) {
      const next = reader.read();
      await vi.advanceTimersByTimeAsync(60000);
      body.enqueue(Uint8Array.of(i));
      expect((await next).value).toEqual(Uint8Array.of(i));
    }
    const stalled = expect(reader.read()).rejects.toMatchObject({ reason: "unreachable" });
    await vi.advanceTimersByTimeAsync(120000);
    await stalled;
  } finally {
    vi.useRealTimers();
  }
});

it("starts a new set when the local snapshot changes during a retry", async () => {
  await run("setup", args);
  snapshot();
  mock.lost = ".env.";
  await send();
  const next = "20270103-030000-daily-1.dump";
  snapshot(next);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(status().failedAt) + 900000);
  await send();
  expect(status()).toMatchObject({ lastName: next, failure: null });
  expect(mock.calls.filter((s) => s.includes(next))).toHaveLength(3);
});

it("warns before accepting overwrite and deletion and leaves settings untouched on refusal", async () => {
  mock = s3("overwrite");
  await run("setup", args.slice(1), "no\n");
  expect(env()).toBe(original);
  expect(log).toContain("上書きで控えを失います");
  expect(log).toContain("控えを消せます");
  await run("setup", args);
  expect(status().protected).toBe(false);
  expect(mock.objects.size).toBe(0);
  expect(read(key())).toMatch(
    /^# endpoint: https:\/\/example.com\n# region: test\n# bucket: store\n# prefix: example.test\n/,
  );
  expect(read(key())).not.toContain(read(root + "/secret"));
  expect(read(key())).not.toContain(args.at(-3));
  await expect(run("fetch", ["--yes"])).rejects.toThrow("settings");
  await expect(run("setup", ["--recipient", "example"])).rejects.toThrow();
});

it("warns when a versioned store lists its names to the server", async () => {
  mock.listable = true;
  await run("setup", args);
  expect(log).toContain("一覧の権限を外してください");
  expect(status().protected).toBe(false);
});

it("restores the copy that the given key opens after the key was made again", async () => {
  const keys: string[] = [];
  snapshot();
  for (const time of ["2027-01-02T00:00:00Z", "2027-01-02T01:00:00Z"]) {
    await run("setup", args);
    await send();
    for (const object of mock.objects.keys())
      if (!mock.modified.has(object)) mock.modified.set(object, time);
    keys.push(identity());
    await run("setup", ["--off"]);
    rmSync(key());
  }
  expect(keys[0]).not.toBe(keys[1]);
  for (const line of keys) {
    rmSync(dirs.backups, { recursive: true });
    await run("fetch", args.slice(1), domain + "\n" + line + "\n");
    expect(read(dirs.backups + "/" + name)).toBe("example");
  }
});

it("requires a new check after a probe error", async () => {
  mock.probeStatus = 503;
  await expect(run("setup", args)).rejects.toThrow("もう一度");
  expect(env()).toBe(original);
  expect(existsSync(key())).toBe(false);
});

it("keeps the confirmation when setup finishes during an upload", async () => {
  await run("setup", args);
  snapshot();
  const line = identity();
  await sendOnce(dirs, async (input, init) => {
    if (existsSync(key())) await run("setup", ["--confirm"], line + "\n");
    return mock.request(input, init);
  });
  expect(status()).toMatchObject({ lastName: name, keyConfirmed: true, keyOnServer: false });
  await run("setup", ["--off"]);
  await run("setup", args);
  expect(identity()).not.toBe(line);
  expect(status().keyConfirmed).toBe(false);
});

it("confirms only a matching key offline and preserves the public key on reconfiguration", async () => {
  await run("setup", args);
  const saved = root + "/saved";
  writeFileSync(saved, read(key()));
  const recipient = parseEnv(env()).OFFSITE_RECIPIENT;
  const count = mock.calls.length;
  await run("setup", ["--confirm"], (await generateX25519Identity()) + "\n\n");
  expect(status().keyConfirmed).toBe(false);
  expect(existsSync(key())).toBe(true);
  await run("setup", ["--confirm", "--key-file", saved]);
  expect(mock.calls).toHaveLength(count);
  expect(status()).toMatchObject({ keyConfirmed: true, keyOnServer: false });
  expect(existsSync(key())).toBe(false);
  await run("setup", ["--yes", "--region", "changed"]);
  expect(log).toContain("# region: changed");
  expect(parseEnv(env()).OFFSITE_RECIPIENT).toBe(recipient);
  expect(status().keyConfirmed).toBe(true);
});

it("retries a pasted key at the end of setup", async () => {
  await run("setup", args);
  const line = identity();
  await run("setup", ["--region", "test"], "\n\n\n\nwrong\n" + line + "\n");
  expect(log).not.toContain(line);
  expect(status().keyConfirmed).toBe(true);
  expect(existsSync(key())).toBe(false);
});

it("resumes only unfinished kinds after a lost response and ignores copies added later", async () => {
  mock = s3("conflict");
  await run("setup", args);
  expect(status().protected).toBe(true);
  expect(mock.calls[1]).toEqual(mock.calls[0]);
  snapshot();
  mock.lost = ".env.";
  await send();
  expect(status()).toMatchObject({ failure: "unreachable", pending: { name, sent: ["files"] } });
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(status().failedAt) + 900000);
  await send();
  expect(status()).toMatchObject({ lastName: name, failure: null });
  expect(mock.calls.filter((s) => s.includes(".files."))).toHaveLength(1);
  expect(mock.calls.filter((s) => s.includes(".env."))).toHaveLength(2);
  for (const kind of ["files", "env", "dump"]) {
    const forged = prefix + "." + kind + ".0.age";
    mock.objects.set(forged, Buffer.from("forged"));
    mock.modified.set(forged, "2027-01-03T00:00:00Z");
  }
  const saved = env();
  rmSync(root + "/.env");
  rmSync(dirs.backups, { recursive: true });
  await run("fetch", ["--yes", ...args.slice(-4)]);
  expect(env()).toBe(saved);
});

it("sends directly with explicit inputs and skips finished files", async () => {
  const recipient = await identityToRecipient(await generateX25519Identity());
  snapshot();
  await sendBackup({
    dump: dirs.backups + "/" + name,
    documents: "missing",
    env: root + "/.env",
    prefix: domain,
    name,
    recipient,
    storage: {
      endpoint: "https://example.com",
      region: "test",
      bucket: "store",
      accessKey: "example",
      secretKey: read(root + "/secret"),
    },
    sent: ["files"],
    fetch: mock.request,
  });
  expect(mock.calls).toHaveLength(2);
  expect(mock.calls[0]).toMatch(/\.env\.[a-z0-9]+\.age$/);
  expect(mock.calls[1]).toMatch(/\.dump\.[a-z0-9]+\.age$/);
  expect(existsSync(dirs.status)).toBe(false);
});
afterEach(() => {
  mock.close();
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

it("encrypts the newest complete set, restores both sizes and skips existing settings", async () => {
  await run("setup", args);
  expect(env()).toContain('OTHER="a b" # keep');
  expect(parseEnv(env()).COMPOSE_PROFILES).toBe("other,offsite");
  expect(mock.calls[0]).toMatch(/^PUT example.test\/setup-check\.[a-z0-9]+\.age$/);
  expect(mock.calls[1]).toContain("list-type=2");
  expect(mock.calls[2]).toBe(mock.calls[0]!.replace("PUT", "DELETE") + "?versionId=one%2Btwo");
  expect(status()).toMatchObject({ protected: true, keyConfirmed: false });
  const key = root + "/" + keyFile;
  const identity = read(key);
  expect(statSync(key).mode & 0o777).toBe(0o600);
  await run("setup", ["--yes"]);
  expect(read(key)).toBe(identity);
  const plain = Buffer.alloc(9 * 1024 * 1024, "private data");
  writeFileSync(dirs.backups + "/" + name + ".files", plain);
  writeFileSync(dirs.backups + "/" + name, "private data");
  writeFileSync(dirs.backups + "/20270103-030000-daily-1.dump.files", "partial");
  mock.calls.length = 0;
  await send();
  expect(status()).toMatchObject({ lastName: name, failure: null, keyOnServer: true });
  expect(mock.calls.map((s) => s.split("?")[0]?.replace(/\.[a-z0-9]+\.age$/, ".age"))).toEqual([
    "POST " + prefix + ".files.age",
    "PUT " + prefix + ".files.age",
    "PUT " + prefix + ".files.age",
    "POST " + prefix + ".files.age",
    "PUT " + prefix + ".env.age",
    "PUT " + prefix + ".dump.age",
  ]);
  expect(mock.parts[0]?.length).toBe(8 * 1024 * 1024);
  for (const bytes of mock.objects.values()) {
    expect(bytes.includes("private data")).toBe(false);
    expect(bytes.includes(read(root + "/secret"))).toBe(false);
  }
  renameSync(key, root + "/saved");
  writeFileSync(root + "/saved", "# example\n" + identity);
  await send();
  expect(status().keyOnServer).toBe(false);
  expect(mock.calls).toHaveLength(6);
  mock.objects.set(domain + "/20270103-030000-daily-1.dump.env.test.age", Buffer.alloc(0));
  const previous = env();
  dirs.project = root + "/new";
  dirs.backups = dirs.project + "/backups";
  mkdirSync(dirs.project);
  const fetchArgs = ["--yes", ...args.slice(-4), "--key-file", root + "/saved"];
  await run("fetch", fetchArgs);
  expect(mock.calls.filter((s) => s.includes("list-type"))).toHaveLength(2);
  expect(readFileSync(dirs.backups + "/" + name + ".files").equals(plain)).toBe(true);
  expect(read(dirs.backups + "/" + name)).toBe("private data");
  expect(env()).toBe(previous);
  expect(statSync(dirs.project + "/.env").mode & 0o777).toBe(0o600);
  expect(log).toContain(
    "docker compose run --rm migrate\ndocker compose run --rm restore " +
      name +
      "\ndocker compose up -d",
  );
  expect(log).not.toContain(identity.trim());
  expect(log).not.toContain(read(root + "/secret"));
  await expect(run("fetch", [...fetchArgs, name])).rejects.toThrow("同じ名前");
  rmSync(dirs.backups, { recursive: true });
  writeFileSync(dirs.project + "/.env", original);
  await run("fetch", [...fetchArgs, name]);
  expect(env()).toBe(original);
}, 15000);

it("keeps the original environment on failure and removes just offsite settings", async () => {
  mock.status = 403;
  await expect(run("setup", args)).rejects.toMatchObject({ reason: "denied" });
  expect(env()).toBe(original);
  expect(existsSync(root + "/" + keyFile)).toBe(false);
  mock.status = 200;
  await run("setup", args);
  await run("setup", ["--off"]);
  expect(parseEnv(env())).toEqual(parseEnv(original));
  expect(existsSync(dirs.status + "/offsite.json")).toBe(false);
  await send();
  expect(existsSync(dirs.status + "/offsite.json")).toBe(false);
});

it.each(["failPart", "failCompletion"] as const)("aborts multipart on %s", async (failure) => {
  mock = s3("abortDenied");
  mock[failure] = true;
  await run("setup", args);
  writeFileSync(dirs.backups + "/" + name + ".files", Buffer.alloc(8 * 1024 * 1024));
  writeFileSync(dirs.backups + "/" + name, "example");
  await send();
  expect(mock.calls.at(-1)).toMatch(/^DELETE .*\.files\.[a-z0-9]+\.age\?uploadId=one%2Btwo$/);
  expect(status()).toMatchObject({ lastName: null, failure: "unreachable" });
  expect(log).not.toContain("private response");
});

it("limits retries, hides exceptions and recovers after fifteen minutes", async () => {
  await run("setup", args);
  writeFileSync(dirs.backups + "/" + name + ".files", "example");
  writeFileSync(dirs.backups + "/" + name, "example");
  mock.calls.length = 0;
  mock.status = 403;
  await send();
  expect(status().failure).toBe("denied");
  const failed = Date.parse(status().failedAt);
  const now = vi.spyOn(Date, "now").mockReturnValue(failed + 899_999);
  await send();
  expect(mock.calls).toHaveLength(1);
  now.mockReturnValue(failed + 900_000);
  mock.status = 302;
  await send();
  expect(status().failure).toBe("unreachable");
  expect(mock.calls).toHaveLength(2);
  now.mockReturnValue(failed + 1_800_000);
  await sendOnce(
    dirs,
    () => Promise.reject(new Error(read(root + "/secret"))),
    (message) => {
      log += message;
    },
  );
  expect(status().failure).toBe("unreachable");
  expect(log).not.toContain(read(root + "/secret"));
  expect(log).not.toContain("example.com");
  now.mockReturnValue(failed + 2_700_000);
  mock.status = 200;
  await send();
  expect(status()).toMatchObject({ failure: null, failedAt: null, lastName: name });
});

it("rejects unsafe endpoints and records missing settings without requests", async () => {
  await run("setup", args);
  const settings = parseEnv(env());
  for (const endpoint of [
    "http://example.com",
    "https://user@example.com",
    "https://example.com/?x=1",
    "https://example.com/#x",
  ]) {
    expect(() => new Storage(domain, { ...destination(settings), endpoint })).toThrow("settings");
  }
  writeFileSync(root + "/.env", original + "COMPOSE_PROFILES=offsite\n");
  await send();
  expect(status().failure).toBe("settings");
  expect(mock.calls).toHaveLength(3);
});

it("keeps the last failure time during the wait and reports a missing companion", async () => {
  await run("setup", args);
  writeFileSync(dirs.backups + "/" + name, "example");
  await send();
  expect(status().failure).toBe("backup");
  expect(mock.calls).toHaveLength(3);
  rmSync(root + "/.env");
  rmSync(root + "/" + keyFile);
  const failedAt = status().failedAt;
  await send();
  expect(status()).toMatchObject({ failedAt, keyOnServer: false });
  await expect(run("setup", args)).rejects.toThrow("先に docker compose run --rm setup");
});

it("reads hidden values from a pipe and rejects a wrong identity or an incomplete set", async () => {
  const secret = read(root + "/secret");
  await run("setup", [], "on\nhttps://example.com\ntest\nstore\nexample\n" + secret + "\n\n");
  expect(log).not.toContain(secret);
  const store = new Storage(domain, destination(parseEnv(env())), mock.request);
  await expect(restore(store, await generateX25519Identity(), dirs)).rejects.toThrow(
    "見つかりません",
  );
  writeFileSync(dirs.backups + "/" + name + ".files", "example");
  writeFileSync(dirs.backups + "/" + name, "example");
  await send();
  rmSync(dirs.backups, { recursive: true });
  await expect(restore(store, await generateX25519Identity(), dirs, name)).rejects.toThrow(
    "復元の鍵",
  );
  expect(readdirSync(dirs.backups)).toEqual([]);
  mock.objects.delete([...mock.objects.keys()].find((k) => k.startsWith(prefix + ".dump."))!);
  await expect(restore(store, identity(), dirs, name)).rejects.toThrow("見つかりません");
  expect(readdirSync(dirs.backups)).toEqual([]);
  for (const invalid of ["../" + name, "dir/" + name, name + ".tmp"]) {
    await expect(restore(store, "", dirs, invalid)).rejects.toThrow("名前");
  }
});
