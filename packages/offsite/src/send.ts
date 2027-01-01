import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv } from "node:util";
import { encrypter, sendBackup } from "./upload.ts";
import { backupName, Failed, destination, settings, type Failure, type Kind } from "./storage.ts";

export const paths = { project: "/project", backups: "/backups", status: "/storage/status" };
export type Paths = typeof paths;
export const keyFile = "offsite-key.txt";
const enabled = (env: Record<string, string | undefined>) =>
  env.COMPOSE_PROFILES?.split(",").some((p) => p.trim() === "offsite");
export function save(file: string, content: string) {
  const temporary = file + "." + randomUUID() + ".tmp";
  writeFileSync(temporary, content, { mode: 0o600, flag: "wx" });
  try {
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

type Status = {
  since: string;
  lastAt: string | null;
  lastName: string | null;
  failedAt: string | null;
  failure: Failure | null;
  keyOnServer: boolean;
  protected: boolean;
  keyConfirmed: boolean;
  pending?: { name: string; sent: Kind[] };
};
const statusFile = (dirs: Paths) => dirs.status + "/offsite.json";
const hasKey = (dirs: Paths) => existsSync(dirs.project + "/" + keyFile);
export function initial(dirs: Paths): Status {
  return {
    since: new Date().toISOString(),
    lastAt: null,
    lastName: null,
    failedAt: null,
    failure: null,
    keyOnServer: hasKey(dirs),
    protected: false,
    keyConfirmed: false,
  };
}
export function writeStatus(dirs: Paths, state: Status) {
  mkdirSync(dirs.status, { recursive: true, mode: 0o700 });
  save(statusFile(dirs), JSON.stringify(state));
}
export function load(dirs: Paths): Status {
  try {
    const state = JSON.parse(readFileSync(statusFile(dirs), "utf8")) as Status;
    if (
      Number.isFinite(Date.parse(state.since)) &&
      (!state.failure || (state.failedAt && Number.isFinite(Date.parse(state.failedAt))))
    )
      return {
        ...state,
        protected: state.protected === true,
        keyConfirmed: state.keyConfirmed === true,
      };
  } catch {
    // First start or unreadable state.
  }
  return initial(dirs);
}

export async function sendOnce(dirs: Paths, request = fetch, log = console.error) {
  const state = load(dirs);
  const previous = JSON.stringify(state);
  const persist = () => {
    const current = load(dirs);
    if (existsSync(statusFile(dirs)) && current.since !== state.since) return;
    state.keyConfirmed = current.keyConfirmed;
    state.protected = current.protected;
    state.keyOnServer = hasKey(dirs);
    writeStatus(dirs, state);
  };
  state.keyOnServer = hasKey(dirs);
  let failure: Failure = "settings";
  try {
    const path = dirs.project + "/.env";
    const env = existsSync(path) ? parseEnv(readFileSync(path, "utf8")) : null;
    if (env && !enabled(env)) return;
    if (!state.failure || Date.now() - Date.parse(state.failedAt!) >= 900_000) {
      if (!env) throw new Failed("settings");
      settings(env.DOMAIN ?? "", destination(env));
      encrypter(env.OFFSITE_RECIPIENT);
      failure = "backup";
      const name = readdirSync(dirs.backups)
        .filter((n) => backupName.test(n))
        .sort()
        .at(-1);
      if (name && name !== state.lastName) {
        if (state.pending?.name !== name) state.pending = { name, sent: [] };
        const pending = state.pending;
        const dump = dirs.backups + "/" + name;
        await sendBackup({
          dump,
          documents: dump + ".files",
          env: path,
          name,
          prefix: env.DOMAIN ?? "",
          recipient: env.OFFSITE_RECIPIENT ?? "",
          storage: destination(env),
          sent: pending.sent,
          fetch: request,
          onSent(kind) {
            pending.sent.push(kind);
            persist();
          },
        });
        delete state.pending;
        state.lastAt = new Date().toISOString();
        state.lastName = name;
        state.failure = null;
        state.failedAt = null;
      }
    }
  } catch (error) {
    state.failure = error instanceof Failed ? error.reason : failure;
    state.failedAt = new Date().toISOString();
    log("外への控えに失敗しました " + state.failure);
  }
  if (JSON.stringify(state) !== previous || !existsSync(statusFile(dirs))) {
    if (
      !existsSync(dirs.project + "/.env") ||
      enabled(parseEnv(readFileSync(dirs.project + "/.env", "utf8")))
    )
      persist();
  }
}

const heartbeat = "/tmp/offsite-ok";
export function healthy() {
  return Date.now() - statSync(heartbeat).mtimeMs < 120_000;
}

export async function send() {
  const current = () => readlinkSync("/releases/current");
  const release = current();
  process.on("SIGTERM", () => process.exit(0));
  setInterval(() => {
    if (current() !== release) process.exit(0);
  }, 1000);
  const touch = () => writeFileSync(heartbeat, "");
  touch();
  setInterval(touch, 60_000);
  while (true) {
    await sendOnce(paths).catch(() => console.error("控えの状態を保存できません"));
    await sleep(60_000);
  }
}
