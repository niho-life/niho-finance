import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from "node:fs";
import { join } from "node:path";
import { validateManifest } from "../../../apps/web/lib/own/contract.ts";

export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const limits = { "manifest.json": 1, "server.mjs": 16, "view.html": 16 };
export const invalid = "会社専用の部分のファイル・大きさ・宣言・番号・ハッシュを確認してください";
export class Refused extends Error {}

/** @param extra files that this program itself put beside the company's */
export function inspect(dir, extra = []) {
  const names = [...Object.keys(limits), ...extra];
  const found = lstatSync(dir).isDirectory() ? readdirSync(dir) : [];
  // Finder and Explorer leave their own files in an opened folder.
  const other = found.filter((name) => !/^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$/.test(name));
  if (other.length !== names.length || !names.every((name) => other.includes(name)))
    throw new Refused(invalid);
  const files = {};
  for (const [name, mb] of Object.entries(limits)) {
    const path = join(dir, name);
    if (!lstatSync(path).isFile()) throw new Refused(invalid);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > mb * 1024 * 1024)
        throw new Refused(invalid);
      const bytes = Buffer.alloc(stat.size);
      if (
        readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length ||
        fstatSync(fd).size !== stat.size
      )
        throw new Refused(invalid);
      files[name] = bytes;
    } finally {
      closeSync(fd);
    }
  }
  const manifest = validateManifest(JSON.parse(files["manifest.json"])).manifest;
  if (
    sha(files["server.mjs"]) !== manifest.serverSha256 ||
    sha(files["view.html"]) !== manifest.viewSha256
  )
    throw new Refused("会社専用の処理のハッシュが一致しません");
  return { files, manifest, hash: sha(files["manifest.json"]) };
}
