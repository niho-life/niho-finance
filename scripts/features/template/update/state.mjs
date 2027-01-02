import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  compare,
  encode,
  fields,
  hash,
  requireThat,
  sameSeries,
  sha,
  validateBundle,
  version,
  feature,
} from "./format.mjs";

export const initial = (set, arch) => ({
  set,
  arch,
  seen: null,
  current: null,
  pending: null,
  previous: null,
  failed: null,
  checkedAt: null,
  appliedAt: null,
});
const validEntry = (entry) => {
  fields(entry, ["version", "bundle", "migration"]);
  requireThat(version(entry.version) && typeof entry.migration === "boolean");
  validateBundle(entry.bundle);
};
export function parseState(bytes) {
  try {
    requireThat(bytes.length < 16384);
    const data = JSON.parse(bytes);
    fields(data, ["state", "checksum"]);
    const { state } = data;
    requireThat(sha(encode(state)) === data.checksum && encode(data).equals(bytes));
    fields(state, [
      "set",
      "arch",
      "seen",
      "current",
      "pending",
      "previous",
      "failed",
      "checkedAt",
      "appliedAt",
    ]);
    for (const value of [state.checkedAt, state.appliedAt])
      requireThat(
        value === null || (typeof value === "string" && new Date(value).toISOString() === value),
      );
    requireThat(feature(state.set) && ["amd64", "arm64"].includes(state.arch));
    const { seen, current, pending, previous } = state;
    if (seen !== null) {
      fields(seen, ["clock", "keys", "releases"]);
      requireThat(Number.isSafeInteger(seen.clock) && seen.clock > 0);
      if (seen.releases === null) requireThat(!current && !previous && !pending);
      for (const item of seen.releases === null ? [seen.keys] : [seen.keys, seen.releases]) {
        fields(item, ["serial", "hash"]);
        requireThat(Number.isSafeInteger(item.serial) && item.serial > 0 && hash(item.hash));
      }
    } else requireThat(!current && !previous && !pending);
    if (current !== null) validEntry(current);
    if (state.failed !== null)
      requireThat(
        current &&
          version(state.failed) &&
          sameSeries(current.version, state.failed) &&
          compare(state.failed, current.version) > 0,
      );
    if (previous !== null) {
      requireThat(current);
      validEntry(previous);
    }
    if (pending !== null) {
      fields(pending, ["target", "backup", "restore"]);
      validEntry(pending.target);
      requireThat(
        current &&
          compare(pending.target.version, current.version) > 0 &&
          (pending.backup === null ||
            (typeof pending.backup === "string" &&
              /^\d{8}-\d{6}-before-\d+\.dump$/.test(pending.backup))) &&
          (pending.restore === false ||
            (pending.restore === true && pending.backup && pending.target.migration)),
      );
    }
    return state;
  } catch {
    requireThat(false, "state");
  }
}
export function save(dir, state) {
  const bytes = encode({ state, checksum: sha(encode(state)) });
  parseState(bytes);
  const temp = dir + "/state.tmp";
  rmSync(temp, { force: true });
  const fd = openSync(temp, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, dir + "/state.json");
  const parent = openSync(dir, "r");
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}
export function load(dir) {
  try {
    requireThat(statSync(dir + "/state.json").size < 16384);
    return parseState(readFileSync(dir + "/state.json"));
  } catch {
    requireThat(false, "state");
  }
}
function publish(dir, args) {
  const [version, checkedAt, appliedAt, pending, problem] = args.map((v) => (v === "-" ? null : v));
  const unapplied = pending && compare(pending, version) > 0 ? pending : null;
  const reason = pending && !unapplied ? null : problem;
  const temp = dir + "/update.json.tmp";
  mkdirSync(dir, { recursive: true });
  rmSync(temp, { recursive: true, force: true });
  writeFileSync(temp, encode({ version, checkedAt, appliedAt, unapplied, reason }), {
    flag: "wx",
    mode: 0o600,
  });
  renameSync(temp, dir + "/update.json");
}
if (process.argv[1] === import.meta.filename) {
  try {
    const [dir, action, ...args] = process.argv.slice(2);
    if (action === "publish") {
      publish(dir, args);
    } else if (action === "init") {
      const [set, arch] = args;
      save(dir, initial(set, arch));
    } else {
      const state = load(dir);
      if (action === "read") {
        console.log(
          [
            state.set,
            state.arch,
            state.current?.version ?? "-",
            state.pending?.target.version ?? "-",
            state.pending?.target.migration ? "yes" : "no",
            state.pending?.backup ?? "-",
            state.checkedAt ?? "-",
            state.appliedAt ?? "-",
            state.pending?.restore ? "yes" : "no",
            state.previous?.version ?? "-",
          ].join(" "),
        );
      } else {
        const [target] = args;
        if (action === "seen") {
          const next = JSON.parse(readFileSync(0, "utf8"));
          if (state.seen) {
            requireThat(next.clock >= state.seen.clock);
            for (const kind of ["keys", "releases"]) {
              const old = state.seen[kind];
              if (old === null) continue;
              requireThat(
                next[kind].serial > old.serial ||
                  (next[kind].serial === old.serial && next[kind].hash === old.hash),
              );
            }
          }
          state.seen = next;
          if (target === "catalog") state.checkedAt = new Date().toISOString();
        } else if (action === "begin") {
          requireThat(!state.pending);
          state.pending = { target: JSON.parse(target), backup: null, restore: false };
        } else if (action === "backup") {
          requireThat(state.pending?.backup === null && target);
          state.pending.backup = target;
        } else if (action === "restoring") {
          requireThat(state.pending?.backup && state.pending.target.migration);
          state.pending.restore = true;
        } else if (action === "commit") {
          const next = state.pending?.target ?? JSON.parse(target);
          state.previous = state.current;
          state.current = next;
          state.pending = null;
          if (
            state.failed &&
            (!sameSeries(next.version, state.failed) || compare(next.version, state.failed) >= 0)
          )
            state.failed = null;
          state.appliedAt = new Date().toISOString();
        } else if (action === "abort") {
          requireThat(state.pending);
          const failed = state.pending.target.version;
          if (
            sameSeries(state.current.version, failed) &&
            (!state.failed || compare(failed, state.failed) > 0)
          )
            state.failed = failed;
          state.pending = null;
        } else requireThat(false);
        save(dir, state);
      }
    }
  } catch {
    console.error("state");
    process.exitCode = 1;
  }
}
