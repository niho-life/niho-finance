"use server";

import {
  enterWorkday,
  getPrismaClient,
  runInTransaction,
  saveCompanyHolidays,
  saveEmployeeWorkTerms,
  saveWorkSettings,
  SettingsError,
  type EmployeeTerms,
  type WorkSettings,
} from "@niho-finance/db";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { readChange } from "@/components/attendance/change";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

export async function saveDayAction(
  employeeId: string,
  workDate: CalendarDate,
  expectedRevision: number,
  form: FormData,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    await enterWorkday(getPrismaClient(), {
      actor,
      employeeId: parseId(employeeId),
      // 退勤を空にできるのは今日の勤務中だけで、enterWorkday が確かめる。
      ...readChange(workDate, expectedRevision, form, true),
    });
    revalidatePath("/", "layout");
    return "保存しました";
  });
}

export async function saveTermsAction(employeeId: string, terms: EmployeeTerms) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    if (terms?.startMinutes !== null && !terms?.weekdays?.length)
      throw new SettingsError("所定の曜日を選んでください");
    await saveEmployeeWorkTerms(getPrismaClient(), parseId(employeeId), terms, actor);
    revalidatePath("/", "layout");
    return "保存しました";
  });
}

export async function saveSettingsAction(
  settings: WorkSettings,
  holidays: { date: CalendarDate; name: string }[],
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await selfServiceIdentity();
    if (!Array.isArray(holidays) || holidays.some((item) => !isCalendarDate(item?.date)))
      throw new SettingsError("会社の休日の日付を確認してください");
    await runInTransaction(getPrismaClient(), async (tx) => {
      await saveWorkSettings(tx, settings, actor);
      await saveCompanyHolidays(tx, holidays, actor);
    });
    revalidatePath("/", "layout");
    return "保存しました";
  });
}
