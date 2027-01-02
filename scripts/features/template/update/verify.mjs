import { createPublicKey } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import {
  catalog,
  checkTar,
  compare,
  encode,
  files,
  limits,
  registry,
  requireThat,
  select,
  selectAuto,
  verifyKeys,
  version,
} from "./format.mjs";
import { load } from "./state.mjs";

function read(file, max) {
  requireThat(statSync(file).size <= max, "size");
  return readFileSync(file);
}

export function unpack(bytes, entry, set) {
  checkTar(bytes, entry.bundle);
  const parts = new Map();
  let pos = 0;
  for (const name of files) {
    const header = bytes.subarray(pos, pos + 512);
    const field = (at, n) =>
      header
        .subarray(at, at + n)
        .toString()
        .split("\0")[0];
    const size = field(124, 12).trim();
    requireThat(
      field(0, 100) === name &&
        field(156, 1) === "0" &&
        field(257, 6) === "ustar" &&
        !field(345, 155) &&
        /^[0-7]+$/.test(size),
      "tar",
    );
    pos += 512;
    const count = parseInt(size, 8);
    requireThat(count > 0 && count <= limits.tar && pos + count <= bytes.length, "tar");
    parts.set(name, bytes.subarray(pos, pos + count));
    pos += Math.ceil(count / 512) * 512;
  }
  requireThat(bytes.length >= pos + 1024 && bytes.subarray(pos).every((b) => b === 0), "tar");
  const compose = parts.get("compose.yaml").toString();
  const images = [...compose.matchAll(/^\s+image: "([^"]+)"$/gm)].map((m) => m[1]);
  const required = ["postgres", "node", "caddy", "cloudflared"];
  const pinned = new Set();
  const image = registry + "-" + set + "@sha256:" + entry.bundle.image;
  requireThat(
    images.includes(image) && images.length === compose.match(/^\s+image:/gm)?.length,
    "image",
  );
  for (const ref of images) {
    if (ref === image) continue;
    const name = required.find((key) => ref.startsWith(registry + "-" + key + "@sha256:"));
    requireThat(name && /@sha256:[a-f0-9]{64}$/.test(ref), "image");
    pinned.add(ref);
  }
  requireThat(
    pinned.size === required.length &&
      required.every((key) =>
        images.some((ref) => ref.startsWith(registry + "-" + key + "@sha256:")),
      ),
    "image",
  );
  return parts;
}
export function plan(list, state, arg) {
  const { current, set, arch } = state;
  const auto = arg === "--auto";
  requireThat(!arg || version(arg) || (auto && current), "version");
  const same = list.releases.find((r) => r.version === current?.version);
  if (same) select(list, set, arch, current, same.version);
  const { target, blocked } = current ? selectAuto(list, state) : {};
  const entry = auto ? target : select(list, set, arch, current, arg || undefined);
  const notice =
    !auto && target && (!blocked || compare(target.version, blocked.version) > 0)
      ? { version: target.version, reason: "manual" }
      : blocked;
  return [
    entry
      ? [
          entry.version,
          entry.bundle.sha256,
          entry.migration ? "yes" : "no",
          JSON.stringify(entry),
        ].join(" ")
      : "-",
    [notice?.version ?? "-", notice?.reason ?? "-"].join(" "),
  ].join("\n");
}

function main() {
  const [action, arg] = process.argv.slice(2);
  const state = load("/state");
  if (action === "keys") {
    const { seen } = verifyKeys(
      createPublicKey(read("/tools/root.pem", 4096)),
      read("/input/keys.json", limits.keys),
      read("/input/keys.sig", 64),
      Date.now(),
      state.seen,
    );
    process.stdout.write(encode(seen));
    return;
  }
  if (action === "catalog" || action === "select") {
    const input = {};
    for (const kind of ["keys", "releases"]) {
      input[kind] = read("/input/" + kind + ".json", limits[kind]);
      input[kind + "Sig"] = read("/input/" + kind + ".sig", 64);
    }
    const result = catalog(
      createPublicKey(read("/tools/root.pem", 4096)),
      input,
      Date.now(),
      state.seen,
    );
    if (action === "catalog") {
      process.stdout.write(encode(result.seen));
      return;
    }
    console.log(plan(result.list, state, arg));
    return;
  }
  requireThat(action === "staged" || action === "active");
  const entry = action === "staged" ? JSON.parse(arg) : state.current;
  const path =
    action === "staged" ? "/input/config.tar" : "/input/" + entry.version + "/config.tar";
  const bytes = read(path, limits.tar);
  const parts = unpack(bytes, entry, state.set);
  if (action === "staged") {
    process.stdout.write(bytes);
  } else {
    for (const [name, bytes] of parts)
      requireThat(read("/input/" + entry.version + "/" + name, limits.tar).equals(bytes), "hash");
  }
}
if (process.argv[1] === import.meta.filename) {
  try {
    main();
  } catch (error) {
    console.error(error.reason ?? "format");
    process.exitCode = 1;
  }
}
