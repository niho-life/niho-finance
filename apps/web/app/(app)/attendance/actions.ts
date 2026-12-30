"use server";

import {
  enterWorkday,
  setAttendanceCredit,
  closeAttendance,
  reopenAttendance,
  setDayTypes,
  getCompanyFeatures,
  getPrismaClient,
  runInTransaction,
  saveCompanyHolidays,
  saveEmployeeWorkTerms,
  saveWorkSettings,
  SettingsError,
  type EmployeeTerms,
  type WorkSettings,
} from "@niho-finance/db";
import { attendanceDayTypes, type AttendanceDayType, type YearMonth } from "@niho-finance/payroll";
import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import { revalidatePath } from "next/cache";
import { readChange } from "@/components/attendance/change";
import { attempt, parseId } from "@/lib/action-result";
import { authorizeAction, selfServiceIdentity } from "@/lib/authz";

async function attendanceActor() {
  if (!(await getCompanyFeatures(getPrismaClient())).attendance)
    throw new SettingsError("勤怠を有効にしてください");
  return selfServiceIdentity();
}

export async function closeAction(
  month: YearMonth,
  employees: { id: string; version: string; replace: boolean }[],
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await attendanceActor();
    const prisma = getPrismaClient();
    const selected = employees.map(({ id, version }) => ({ id: parseId(id), version }));
    const replacements = employees.filter((e) => e.replace === true).map((e) => e.id);
    await closeAttendance(
      prisma,
      { month, employees: selected, replaceImported: replacements.length > 0, replacements },
      actor,
    );
    revalidatePath("/", "layout");
    return selected.length + " 人の勤怠を締めました";
  });
}

export async function reopenAction(month: YearMonth, id: string, reason: string) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    await reopenAttendance(
      getPrismaClient(),
      { month, employeeIds: [parseId(id)], reason },
      await attendanceActor(),
    );
    revalidatePath("/", "layout");
    return "締めを解除しました";
  });
}

export async function saveDayAction(
  employeeId: string,
  workDate: CalendarDate,
  expectedRevision: number,
  form: FormData,
) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = await attendanceActor();
    const id = parseId(employeeId);
    const type = form.get("dayType");
    if (type !== null && type !== "" && !attendanceDayTypes.includes(type as AttendanceDayType))
      throw new SettingsError("日の区分を確認してください");
    await runInTransaction(getPrismaClient(), async (tx) => {
      const change = readChange(workDate, expectedRevision, form, true);
      const setType = () =>
        setDayTypes(
          tx,
          {
            employeeId: id,
            days: [{ workDate, type: (type || null) as AttendanceDayType | null }],
          },
          actor,
        );
      if (type === "workday" || type === "") await setType();
      await enterWorkday(tx, {
        actor,
        employeeId: id,
        ...change,
      });
      if (type && type !== "workday") await setType();
      const credit = form.get("credit");
      if (
        change.after.leave === "absence" &&
        credit !== null &&
        (await getCompanyFeatures(tx)).paidLeave
      )
        await setAttendanceCredit(
          tx,
          actor,
          id,
          workDate,
          (credit || null) as "injury" | "shutdown" | null,
        );
    });
    revalidatePath("/", "layout");
    return "保存しました";
  });
}

export async function saveTermsAction(employeeId: string, terms: EmployeeTerms, leaveOnly = false) {
  const denied = await authorizeAction("accountant");
  if (denied) return denied;
  return attempt(async () => {
    const actor = leaveOnly ? await selfServiceIdentity() : await attendanceActor();
    if (terms?.startMinutes !== null && !terms?.weekdays?.length)
      throw new SettingsError("所定の曜日を選んでください");
    await saveEmployeeWorkTerms(getPrismaClient(), parseId(employeeId), terms, actor, leaveOnly);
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
    const actor = await attendanceActor();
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
