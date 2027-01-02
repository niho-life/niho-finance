import { getPrismaClient, syncOwnChanges } from "@niho-finance/db";
import { declaration } from "./declaration";

export async function registerOwnChanges() {
  await syncOwnChanges(getPrismaClient(), declaration.changes);
}
