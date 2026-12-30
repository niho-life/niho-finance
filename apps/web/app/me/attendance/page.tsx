import {
  listOwnMonth,
  loadPunchClock,
  resolveRequestApproval,
  todayInJapan,
} from "@niho-finance/db";
import { DayList } from "@/components/attendance/day-list";
import {
  monthSelection,
  monthSummary,
  requestedMonth,
  type MonthQuery,
} from "@/components/attendance/month";
import { MonthHeader } from "@/components/attendance/month-header";
import { duration } from "@/components/attendance/time";
import { SelfServiceHeader } from "../header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { Clock } from "./clock";

export const metadata = { title: "勤怠" };

export default async function AttendancePage({ searchParams }: MonthQuery) {
  const actor = await selfServiceIdentity();
  const employeeId = actor.employeeId;
  if (!employeeId) return <SelfServiceHeader title="勤怠" meta="記録対象外" />;
  const prisma = await db();
  const now = new Date();
  const today = todayInJapan(now);
  const month = requestedMonth((await searchParams).month);
  const [clock, row, approval] = await Promise.all([
    loadPunchClock(prisma, { employeeId, actor, now }),
    listOwnMonth(prisma, { employeeId, actor, month, today }),
    actor.role !== "employee" ? resolveRequestApproval(prisma, actor.id) : null,
  ]);
  const selection = monthSelection(row.month, today, row.terms.wageClosingDay);
  const { days, attendance, worked } = monthSummary(row, today);
  return (
    <div className="max-w-2xl">
      <SelfServiceHeader title="勤怠" />
      <Clock clock={clock} today={today} />
      <MonthHeader
        selection={selection}
        href="/me/attendance"
        meta={`出勤 ${attendance} 日・労働 ${duration(worked)}`}
      />
      <DayList
        days={days}
        today={today}
        terms={row.terms}
        approvalSkipped={approval?.kind === "skipped"}
      />
    </div>
  );
}
