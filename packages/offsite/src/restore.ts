import {
  createWriteStream,
  existsSync,
  copyFileSync,
  constants,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { Decrypter } from "age-encryption";
import { backupName, Failed, Notice, type Kind, type Storage } from "./storage.ts";
import type { Paths } from "./send.ts";

export async function restore(store: Storage, identity: string, dirs: Paths, requested?: string) {
  if (requested !== undefined && !backupName.test(requested))
    throw new Notice("控えの名前を確認してください");
  const { name, group } = await store.select(requested);
  const age = new Decrypter();
  const wrongKey = "復元の鍵を確認してください";
  try {
    age.addIdentity(identity);
  } catch {
    throw new Notice(wrongKey);
  }
  const open = async (copies: { key: string }[]) => {
    for (const { key } of copies) {
      const stop = new AbortController();
      const stream = await store.get(key, stop.signal);
      try {
        return await age.decrypt(stream);
      } catch (error) {
        stop.abort();
        // A copy sent before the key was made again.
        if (!(error instanceof Error && error.message.startsWith("no identity matched")))
          throw error;
      }
    }
    throw new Notice(wrongKey);
  };
  const env = dirs.project + "/.env";
  const files = new Map<Kind, string>([["files", dirs.backups + "/" + name + ".files"]]);
  if (!existsSync(env)) files.set("env", env);
  files.set("dump", dirs.backups + "/" + name);
  mkdirSync(dirs.backups, { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(dirs.backups + "/.fetch-");
  const envTemp = env + "." + randomUUID();
  const staged = new Map<string, string>();
  const published: string[] = [];
  try {
    for (const [kind, target] of files) {
      if (existsSync(target)) throw new Notice("同じ名前の控えがあります");
      const copies = group.get(kind);
      if (!copies) throw new Notice("控えが見つかりません");
      const path = target === env ? envTemp : temporary + "/" + kind;
      try {
        await pipeline(await open(copies), createWriteStream(path, { mode: 0o600, flags: "wx" }));
      } catch (error) {
        if (error instanceof Failed || error instanceof Notice) throw error;
        throw new Failed("backup");
      }
      staged.set(target, path);
    }
    for (const [target, path] of staged) {
      if (target === env) {
        // The project and backups can be separate mounts.
        copyFileSync(path, target, constants.COPYFILE_EXCL);
      } else {
        if (existsSync(target)) throw new Notice("同じ名前の控えがあります");
        renameSync(path, target);
      }
      published.push(target);
    }
    return name;
  } catch (error) {
    for (const target of published) rmSync(target, { force: true });
    throw error;
  } finally {
    rmSync(envTemp, { force: true });
    rmSync(temporary, { recursive: true, force: true });
  }
}
