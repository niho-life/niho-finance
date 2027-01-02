import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { Encrypter } from "age-encryption";
import { attempt, backupName, Failed, Storage, type Destination, type Kind } from "./storage.ts";

export function encrypter(recipient?: string) {
  const age = new Encrypter();
  try {
    if (!recipient || !/^age1[a-z0-9]{58}$/.test(recipient)) throw new Failed("settings");
    age.addRecipient(recipient);
    return age;
  } catch {
    throw new Failed("settings");
  }
}

export async function sendBackup({
  dump,
  documents,
  env,
  name,
  prefix,
  recipient,
  storage,
  sent,
  fetch,
  onSent,
}: {
  dump: string;
  documents: string;
  env: string;
  name: string;
  prefix: string;
  recipient: string;
  storage: Destination;
  sent: readonly Kind[];
  fetch: typeof globalThis.fetch;
  onSent?: (kind: Kind) => void;
}) {
  if (!backupName.test(name)) throw new Failed("backup");
  const store = new Storage(prefix, storage, fetch);
  const age = encrypter(recipient);
  const files = { files: documents, env, dump };
  for (const kind of ["files", "env", "dump"] as const) {
    if (sent.includes(kind)) continue;
    const input = createReadStream(files[kind]);
    try {
      const stream = Readable.toWeb(input) as ReadableStream<Uint8Array>;
      await store.put(name + "." + kind + "." + attempt() + ".age", await age.encrypt(stream));
      onSent?.(kind);
    } finally {
      input.destroy();
    }
  }
}
