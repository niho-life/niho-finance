import { listPendingLeaveRequests } from "../leave-requests";
import { paidLeaveWork } from "../paid-leave";
import { attendanceActions } from "../attendance-closing";
import { yearMonthLabel } from "@niho-finance/payroll";
import { listPendingCorrections } from "../workdays";
import { type CalendarDate } from "@niho-finance/ledger";
import type { Db } from "../audit";
import { fromDbDate, todayInJapan } from "../dates";
import type { ActionItem, ActionOptions } from "../action-center";
import type { Feature } from "./types";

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

export const attendance: Feature = { keys: ["paidLeave", "attendance"], actions, openWork };
