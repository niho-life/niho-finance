import { listPendingLeaveRequests } from "../leave-requests";
import { paidLeaveWork } from "../paid-leave";
import { attendanceActions } from "../attendance-closing";
import { yearMonthLabel, leaveAmount } from "@niho-finance/payroll";
import { listPendingCorrections } from "../workdays";
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "../audit";
import { fromDbDate, toDbDate, todayInJapan } from "../dates";
import type { ActionItem, ActionOptions } from "../action-center";
import {
  employeeSelect,
  records,
  employedOn,
  valueOf,
  effectiveTerms,
  scheduledType,
  settingsOf,
} from "../workdays";
import { dayProblems, workedMinutes } from "@niho-finance/payroll";
import { SettingsError } from "../errors";
import type { AttendanceDays, AttendanceRange, Feature } from "./types";

async function* actions(db: Db, today: CalendarDate, options: ActionOptions) {
  const items: ActionItem[] = [];
  if (options.commentRole === "viewer") return;
  // The first two rounds collect payroll and book rows before approvals.
  yield;
  yield;
  if (options.commentRole === "owner" || options.commentRole === "accountant") {
    const { waiting, urgent } = await paidLeaveWork(db, today);
    if (waiting)
      items.push({
        key: "paid-leave-grants",
        category: "record",
        kind: "problem",
        date: today,
        title: "有給休暇の付与",
        status: waiting + " 人",
        label: "付与を確認する",
        href: "/leave?grant=1",
      });
    if (urgent)
      items.push({
        key: "paid-leave-deadlines",
        category: "record",
        kind: "problem",
        date: today,
        title: "有給休暇の年 5 日",
        status: urgent + " 人・期限まで 90 日以内",
        label: "取得を確認する",
        href: "/leave",
      });
  }
  const attendanceEnabled =
    (options.expenseApprovalActorId ||
      options.commentRole === "owner" ||
      options.commentRole === "accountant") &&
    (
      await db.company.findFirst({
        orderBy: { createdAt: "asc" },
        select: { attendanceEnabled: true },
      })
    )?.attendanceEnabled;
  if (
    attendanceEnabled &&
    (options.commentRole === "owner" || options.commentRole === "accountant")
  ) {
    for (const { month, date, open, warnings, over } of await attendanceActions(db, today)) {
      const href = "/attendance?month=" + month;
      if (open)
        items.push({
          key: "attendance-close:" + month,
          category: "record",
          kind: "problem",
          date,
          title: yearMonthLabel(month) + "の勤怠",
          status: "未締め " + open + " 人",
          label: "勤怠を締める",
          href,
        });
      if (warnings)
        items.push({
          key: "attendance-overtime:" + month,
          category: "record",
          kind: "problem",
          date: date > today ? today : date,
          title: yearMonthLabel(month) + "の時間外",
          status: (over ? "上限超過・接近" : "上限接近") + " " + warnings + " 人",
          tone: over ? "danger" : "warn",
          label: "勤怠を確認",
          href,
        });
    }
  }
  if (options.expenseApprovalActorId) {
    if ((await db.company.findFirst({ select: { paidLeaveEnabled: true } }))?.paidLeaveEnabled) {
      for (const row of await listPendingLeaveRequests(db, options.expenseApprovalActorId)) {
        const title = row.cancelOf ? "休暇取消" : "休暇申請";
        items.push({
          key: "leave-request:" + row.id,
          category: "payment",
          kind: "waiting",
          date: fromDbDate(row.startsOn),
          title,
          partner: row.employee.name,
          status: title + "の承認待ち",
          label: "申請を確認",
          href: "/me/leave/" + row.id + "?from=actions",
        });
      }
    }
    const corrections = attendanceEnabled
      ? await listPendingCorrections(db, options.expenseApprovalActorId)
      : [];
    for (const request of corrections)
      items.push({
        key: `attendance-correction:${request.id}`,
        category: "payment",
        kind: "waiting",
        date: fromDbDate(request.workDate),
        title: "勤怠修正",
        partner: request.employee.name,
        status: "勤怠修正の承認待ち",
        label: "申請を確認",
        href: `/me/attendance/corrections/${request.id}?from=actions`,
      });
  }
  yield items;
}

async function openWork(db: Db) {
  const [paidLeave, attendance] = await Promise.all([
    paidLeaveWork(db, todayInJapan()),
    db.attendanceCorrection.count({ where: { status: "pending" } }),
  ]);
  return {
    paidLeave:
      paidLeave.waiting +
      paidLeave.urgent +
      (await db.leaveRequest.count({ where: { status: "pending" } })),
    attendance,
  };
}

export async function attendanceDays(
  db: Db,
  { from, to, employeeId, schedule }: AttendanceRange,
): Promise<AttendanceDays> {
  const start = toDbDate(from),
    end = toDbDate(to);
  if (end < start || end.getTime() - start.getTime() >= 62 * 86400000)
    throw new SettingsError("勤務の期間は62日以内にしてください");
  if (
    !(
      await db.company.findFirst({
        orderBy: { createdAt: "asc" },
        select: { attendanceEnabled: true },
      })
    )?.attendanceEnabled
  )
    return { employees: [], days: [] };
  const employees = (
    await db.employee.findMany({
      where: employeeId ? { id: employeeId } : {},
      select: employeeSelect,
    })
  ).filter(
    (e) =>
      records(e) &&
      (!e.hiredOn || e.hiredOn <= end) &&
      (!e.leftOn || e.leftOn >= start) &&
      (e.isActive || e.leftOn),
  );
  const byId = new Map(employees.map((e) => [e.id, e]));
  const rows = await db.attendanceDay.findMany({
    where: { employeeId: { in: [...byId.keys()] }, workDate: { gte: start, lte: end } },
    orderBy: { workDate: "asc" },
  });
  const days: AttendanceDays["days"] = [];
  const now = new Date();
  for (const row of rows) {
    const date = fromDbDate(row.workDate);
    if (!employedOn(byId.get(row.employeeId)!, date)) continue;
    const day = valueOf(row);
    const working = !!day.start && !day.end;
    const problem = dayProblems(day, { now }).some(
      (p) => !working || (p !== "missing_clock_out" && p !== "missing_break_end"),
    );
    if (!problem && !day.start && !day.leave && !day.leaveMinutes) continue;
    const state = problem ? "problem" : working ? "working" : day.start ? "finished" : "leave";
    days.push({
      employeeId: row.employeeId,
      date,
      state,
      minutes: state === "finished" ? workedMinutes(day).worked : null,
    });
  }
  const result: AttendanceDays = {
    employees: employees.map(({ id, name }) => ({ id, name })),
    days,
  };
  if (schedule && employees.length) {
    const [settings, holidays] = await Promise.all([
      settingsOf(db),
      db.companyHoliday.findMany({
        where: { isActive: true, date: { gte: start, lte: end } },
        select: { date: true },
      }),
    ]);
    const dates = holidays.map((h) => fromDbDate(h.date));
    result.schedule = employees.flatMap((employee) => {
      const terms = effectiveTerms(settings, employee.workTerms);
      const list = [];
      for (let date = from; date <= to; date = addDays(date, 1))
        list.push({
          employeeId: employee.id,
          date,
          scheduled: scheduledType(date, terms, dates) === "workday",
        });
      return list;
    });
  }
  return result;
}

import { aiAttendance } from "./ai-attendance";
export const attendance: Feature = {
  aiRequests: aiAttendance,
  attendanceDays,
  keys: ["paidLeave", "attendance"],
  calendarSources(_db, user, enabled, today) {
    if (!enabled.paidLeave) return [];
    const sources: ("leave" | "team_leave")[] = [];
    if (
      user.employee?.kind === "employee" &&
      (!user.employee.hiredOn || user.employee.hiredOn <= toDbDate(today))
    )
      sources.push("leave");
    if (user.role === "owner" || user.role === "accountant") sources.push("team_leave");
    return sources;
  },
  async calendar(db, { user, sources, from, to }) {
    const team = sources.includes("team_leave");
    const rows = await db.leaveRequest.findMany({
      where: {
        status: "approved",
        cancelOf: null,
        ...(!team && { employeeId: user.employeeId! }),
        startsOn: { lte: toDbDate(to) },
        endsOn: { gte: toDbDate(from) },
      },
      select: {
        id: true,
        employeeId: true,
        dates: true,
        workOn: true,
        unit: true,
        minutes: true,
        employee: { select: { name: true } },
      },
    });
    return rows.flatMap((row) => {
      const own = sources.includes("leave") && row.employeeId === user.employeeId;
      const title = !own
        ? "休暇"
        : row.unit === "half"
          ? "休暇 半日"
          : row.unit === "hour"
            ? "休暇 " + leaveAmount(0, row.minutes)
            : "休暇";
      return row.dates
        .filter((date) => date.getTime() !== row.workOn?.getTime())
        .map((date) => ({
          uid: "leave-" + row.id + "-" + fromDbDate(date),
          source: own ? ("leave" as const) : ("team_leave" as const),
          title,
          name: own ? null : row.employee.name,
          startsOn: fromDbDate(date),
          endsOn: fromDbDate(date),
          path: own ? "/me/leave/" + row.id : "/leave/" + row.employeeId,
        }));
    });
  },
  actions,
  openWork,
};
