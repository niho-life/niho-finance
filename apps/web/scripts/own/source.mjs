import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function sourceHash(dir) {
  const hash = createHash("sha256");
  function visit(folder, prefix) {
    if (!lstatSync(folder).isDirectory()) throw new Error("own: directory required");
    for (const name of readdirSync(folder).sort()) {
      if (/^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$|\.(?:log|tsbuildinfo)$/.test(name)) continue;
      const path = join(folder, name);
      const stat = lstatSync(path);
      const key = prefix + name;
      if (stat.isDirectory()) visit(path, key + "/");
      else if (stat.isFile()) {
        hash.update(key + "\0");
        hash.update(createHash("sha256").update(readFileSync(path)).digest());
      } else throw new Error("own: regular files only");
    }
  }
  visit(dir, "");
  return hash.digest("hex");
}
