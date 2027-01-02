import { createPrivateKey, createPublicKey } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, writeFileSync } from "node:fs";
import {
  document,
  encode,
  publicKey,
  requireThat,
  sha,
  signature,
  verifyKeys,
} from "../features/template/update/format.mjs";

export function offline(serial, paths) {
  const fd = openSync("root.key", constants.O_RDONLY | constants.O_NOFOLLOW);
  let root;
  try {
    const stat = fstatSync(fd);
    requireThat(
      stat.isFile() &&
        stat.uid === process.getuid() &&
        (stat.mode & 0o077) === 0 &&
        stat.size <= 4096,
      "permissions",
    );
    root = createPrivateKey(readFileSync(fd));
  } finally {
    closeSync(fd);
  }
  const keys = paths.map((path) =>
    publicKey(createPublicKey(readFileSync(path))).toString("base64"),
  );
  const data = encode(document(serial, { keys }, Date.now(), 365));
  const sig = signature("keys", data, root);
  verifyKeys(createPublicKey(root), data, sig, Date.now());
  const pem = createPublicKey(root).export({ type: "spki", format: "pem" });
  for (const [file, bytes] of [
    ["root.pem", pem],
    ["keys.json", data],
    ["keys.sig", sig],
  ])
    writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
  return sha(pem);
}
if (process.argv[1] === import.meta.filename) {
  try {
    const [serial, ...paths] = process.argv.slice(2);
    console.log("根の公開鍵の指紋", offline(Number(serial), paths));
  } catch {
    console.error("鍵の権限・公開鍵・通し番号・出力先を確認してください。");
    process.exitCode = 1;
  }
}
