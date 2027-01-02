"use server";
import { saveWorkHours, loadHoursCalendar } from "@niho-finance/db";
import { isCalendarDate } from "@niho-finance/ledger";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";
import { attempt } from "@/lib/action-result";
import { db } from "@/lib/data";
import { revalidatePath } from "next/cache";

export async function hoursAction(input: unknown) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  const result = await attempt(async () =>
    saveWorkHours(await db(), input, { actor: (await selfServiceIdentity()).email }),
  );
  if (result.ok) {
    revalidatePath("/me/hours");
    revalidatePath("/customers", "layout");
    revalidatePath("/actions");
  }
  return result;
}

export async function reloadHoursAction(date: string, view: "week" | "month", user?: string) {
  const denied = await authorizeAction("employee");
  if (denied) return denied;
  if (
    !isCalendarDate(date) ||
    (view !== "week" && view !== "month") ||
    (user !== undefined && !user)
  )
    return { ok: false as const, error: "日付を確認してください" };
  return attempt(async () =>
    loadHoursCalendar(
      await db(),
      { date, view },
      { actor: (await selfServiceIdentity()).email },
      user,
    ),
  );
}
