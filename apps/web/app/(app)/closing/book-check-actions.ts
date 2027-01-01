"use server";

import { requireBooks } from "@/lib/books-guard";
import { getPrismaClient, saveMonthlyBookCheck } from "@niho-finance/db";
import {
  BOOK_CHECK_KINDS,
  daysBetween,
  isCalendarDate,
  type CalendarDate,
} from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { attempt } from "@/lib/action-result";
import { actor } from "@/lib/actor";
import { authorizeAction } from "@/lib/authz";

const date = z.custom<CalendarDate>(isCalendarDate);

const input = z
  .object({
    kind: z.enum(BOOK_CHECK_KINDS),
    target: z.string().min(1).max(500),
    reason: z.string().trim().max(200).nullable(),
    confirmed: z.boolean(),
    from: date,
    to: date,
  })
  .refine(
    ({ from, to }) => from <= to && daysBetween(from, to) <= 31,
    "月次確認の対象月を選び直してください",
  );

export async function saveMonthlyBookCheckAction(values: unknown) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  await requireBooks();
  const result = await attempt(async () =>
    saveMonthlyBookCheck(getPrismaClient(), input.parse(values), await actor()),
  );
  if (result.ok) revalidatePath("/closing");
  return result;
}
