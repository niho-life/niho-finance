import { getPrismaClient, syncOwnChanges } from "@niho-finance/db";
import { release } from "./declaration";

export async function registerOwnChanges() {
  const own = release();
  if (own) await syncOwnChanges(getPrismaClient(), own.manifest.changes, own.hash);
}
