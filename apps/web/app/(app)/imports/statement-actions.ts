"use server";

import { requireBooks } from "@/lib/books-guard";
import {
  clearStatementNone,
  getPrismaClient,
  markStatementNone,
  todayInJapan,
  updateStatementSource,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { attempt } from "@/lib/action-result";
import type { ActionResult } from "@/lib/action-types";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

async function write<T>(run: (options: { actor: string }) => Promise<T>): Promise<ActionResult<T>> {
  const result = await attempt(async () => run({ actor: await actor() }));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function updateStatementSourceAction(input: {
  walletId: string;
  statementUrl: string;
  statementReminder: boolean;
}): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async (options) => {
    await updateStatementSource(getPrismaClient(), input, options);
    return null;
  });
}

export async function markStatementNoneAction(
  walletId: string,
  through: CalendarDate,
): Promise<ActionResult<CalendarDate>> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write((options) =>
    markStatementNone(getPrismaClient(), { walletId, through, today: todayInJapan() }, options),
  );
}

export async function clearStatementNoneAction(walletId: string): Promise<ActionResult> {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  return write(async (options) => {
    await clearStatementNone(getPrismaClient(), walletId, options);
    return null;
  });
}
