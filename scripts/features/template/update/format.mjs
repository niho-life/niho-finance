import { createHash, createPublicKey, sign, verify } from "node:crypto";

export const day = 86400000;
export const limits = { keys: 32768, releases: 1048576, tar: 4194304 };
export const files = ["compose.yaml", "Caddyfile", "setup.mjs", "backup.sh", "jobs.mjs"];
export const repo = "niho-life/niho-office";
export const registry = "ghcr.io/" + repo;
export const contract = 2;
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const hash = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const version = (value) =>
  typeof value === "string" && /^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(value);
export const feature = (value) =>
  typeof value === "string" &&
  value.length <= 100 &&
  /^[a-z]+(-[a-z]+)*$/.test(value) &&
  value.split("-").sort().join("-") === value &&
  new Set(value.split("-")).size === value.split("-").length;
export const compare = (a, b) => {
  const left = a.split(".").map(Number),
    right = b.split(".").map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
};
export const sameSeries = (a, b) =>
  a.slice(0, a.lastIndexOf(".")) === b.slice(0, b.lastIndexOf("."));
export function requireThat(ok, code = "format") {
  if (!ok) throw Object.assign(new Error(code), { reason: code });
}
export function fields(obj, names) {
  requireThat(
    obj &&
      typeof obj === "object" &&
      !Array.isArray(obj) &&
      Object.keys(obj).length === names.length &&
      names.every((k) => Object.hasOwn(obj, k)),
  );
}
const number = (n) => Number.isSafeInteger(n) && n > 0;
const message = (kind, bytes) =>
  Buffer.concat([Buffer.from("niho-office " + kind + " v1\n"), bytes]);
export const signature = (kind, bytes, key) => sign(null, message(kind, bytes), key);
export const encode = (value) => Buffer.from(JSON.stringify(value) + "\n");
export function publicKey(key) {
  const obj = key.type === "public" ? key : createPublicKey(key);
  requireThat(obj.asymmetricKeyType === "ed25519", "key");
  return obj.export({ type: "spki", format: "der" });
}
function decodeKey(value) {
  requireThat(typeof value === "string" && /^[A-Za-z0-9+/]{59}=$/.test(value), "key");
  const key = createPublicKey({ type: "spki", format: "der", key: Buffer.from(value, "base64") });
  requireThat(publicKey(key).toString("base64") === value, "key");
  return key;
}
function timestamp(value) {
  requireThat(
    typeof value === "string" &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString().replace(".000Z", "Z") === value,
    "date",
  );
  return Date.parse(value);
}
export function document(serial, body, now = Date.now(), days = 90) {
  const date = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { schema: 1, serial, issued: date(now), expires: date(now + days * day), ...body };
}
function read(kind, bytes, sig, keys, now, seen) {
  requireThat(bytes.length > 0 && bytes.length <= limits[kind], "size");
  requireThat(
    sig.length === 64 && keys.some((key) => verify(null, message(kind, bytes), key, sig)),
    "signature",
  );
  const value = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes));
  fields(value, ["schema", "serial", "issued", "expires", kind]);
  requireThat(
    value.schema === 1 &&
      number(value.serial) &&
      Array.isArray(value[kind]) &&
      value[kind].length > 0,
  );
  requireThat(encode(value).equals(bytes));
  const issued = timestamp(value.issued),
    expiry = timestamp(value.expires);
  requireThat(expiry > issued && (kind === "keys" || expiry - issued === 90 * day), "date");
  requireThat(issued <= now, "clock");
  requireThat(now < expiry, "expired");
  if (seen) {
    requireThat(value.serial >= seen.serial, "rollback");
    requireThat(value.serial !== seen.serial || sha(bytes) === seen.hash, "equivocation");
  }
  return value;
}
export function validateBundle(bundle) {
  fields(bundle, ["image", "sha256", "size"]);
  requireThat(
    hash(bundle.image) && hash(bundle.sha256) && number(bundle.size) && bundle.size <= limits.tar,
  );
}
export function validateRelease(entry) {
  fields(entry, ["version", "security", "from", "interface", "notes", "sets"]);
  requireThat(
    version(entry.version) &&
      typeof entry.security === "boolean" &&
      number(entry.interface) &&
      typeof entry.notes === "string" &&
      entry.notes.trim() &&
      entry.notes.length <= 8192,
  );
  requireThat(
    entry.from &&
      typeof entry.from === "object" &&
      !Array.isArray(entry.from) &&
      Object.entries(entry.from).every(
        ([v, migration]) =>
          version(v) && compare(v, entry.version) < 0 && typeof migration === "boolean",
      ),
  );
  requireThat(
    entry.sets &&
      typeof entry.sets === "object" &&
      !Array.isArray(entry.sets) &&
      Object.keys(entry.sets).length > 0,
  );
  for (const [set, arch] of Object.entries(entry.sets)) {
    requireThat(feature(set));
    fields(arch, ["amd64", "arm64"]);
    for (const bundle of Object.values(arch)) validateBundle(bundle);
  }
}
export function verifyKeys(root, bytes, sig, now, state) {
  requireThat(!state || now >= state.clock, "clock");
  const list = read("keys", bytes, sig, [root], now, state?.keys);
  const keys = list.keys.map(decodeKey);
  requireThat(
    new Set(list.keys).size === keys.length &&
      !list.keys.includes(publicKey(root).toString("base64")),
    "key",
  );
  return {
    keys,
    seen: {
      clock: now,
      keys: { serial: list.serial, hash: sha(bytes) },
      releases: state?.releases ?? null,
    },
  };
}
export function catalog(root, input, now, state) {
  const { keys, seen } = verifyKeys(root, input.keys, input.keysSig, now, state);
  const list = read("releases", input.releases, input.releasesSig, keys, now, state?.releases);
  const versions = new Set();
  for (const entry of list.releases) {
    validateRelease(entry);
    requireThat(!versions.has(entry.version), "duplicate");
    versions.add(entry.version);
  }
  return {
    list,
    seen: { ...seen, releases: { serial: list.serial, hash: sha(input.releases) } },
  };
}
export function select(list, set, arch, current, requested) {
  let entry;
  if (requested) entry = list.releases.find((r) => r.version === requested);
  else {
    const sorted = [...list.releases].sort((a, b) => compare(b.version, a.version));
    entry =
      sorted.find(
        (r) =>
          r.sets[set]?.[arch] &&
          r.interface === contract &&
          (!current || Object.hasOwn(r.from, current.version)),
      ) ?? sorted[0];
  }
  requireThat(entry, "version");
  const bundle = entry.sets[set]?.[arch];
  requireThat(bundle, "feature");
  requireThat(entry.interface === contract, "interface");
  let migration = false;
  if (current?.version === entry.version)
    requireThat(sha(encode(bundle)) === sha(encode(current.bundle)), "equivocation");
  else if (current) {
    requireThat(Object.hasOwn(entry.from, current.version), "version");
    migration = entry.from[current.version];
  }
  return { version: entry.version, bundle, migration };
}
export function selectAuto(list, { set, arch, current, failed }) {
  const releases = list.releases
    .filter((r) => r.security && compare(r.version, current.version) > 0)
    .sort((a, b) => compare(b.version, a.version));
  let blocked = null;
  for (const r of releases) {
    const from = r.from[current.version];
    let reason;
    if (!sameSeries(r.version, current.version)) reason = "series";
    else if (failed && compare(r.version, failed) <= 0) reason = "rollback";
    else if (r.interface !== contract) reason = "interface";
    else if (!r.sets[set]?.[arch]) reason = "feature";
    else if (from === undefined) reason = "source";
    else if (from !== false) reason = "migration";
    else return { target: select(list, set, arch, current, r.version), blocked };
    blocked ??= { version: r.version, reason };
  }
  return { target: null, blocked };
}
export function checkTar(bytes, bundle) {
  requireThat(bytes.length === bundle.size && sha(bytes) === bundle.sha256, "hash");
}
