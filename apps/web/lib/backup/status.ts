import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { appEnv } from "../env";

const timestamp = z.iso.datetime({ offset: true });
const local = z.object({ lastAt: timestamp, lastName: z.string().min(1) });
const offsite = z.object({
  since: timestamp,
  lastAt: timestamp.nullable(),
  lastName: z.string().min(1).nullable(),
  failedAt: timestamp.nullable(),
  failure: z.enum(["settings", "denied", "unreachable", "backup"]).nullable(),
  keyOnServer: z.boolean(),
  protected: z.boolean().default(false),
  keyConfirmed: z.boolean().default(false),
});

async function read<T>(path: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : ("invalid" as const);
  }
}

export async function readBackupStatus(dir = appEnv().NIHO_FINANCE_BACKUP_STATUS_DIR) {
  if (!dir) return null;
  const [inside, outside] = await Promise.all([
    read(join(dir, "local.json"), local),
    read(join(dir, "offsite.json"), offsite),
  ]);
  return { inside, outside };
}
