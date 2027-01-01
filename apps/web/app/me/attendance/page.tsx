import { isCalendarDate } from "@niho-finance/ledger";
import {
  getAttendanceCorrection,
  SettingsError,
  userDisplayName,
  monthSummary,
  totals,
} from "@niho-finance/db";
import {
  fromDbDate,
  loadOwnAttendance,
  listPendingCorrections,
  loadPunchClock,
  resolveRequestApproval,
  todayInJapan,
} from "@niho-finance/db";
import { DayList } from "@/components/attendance/day-list";
import {
  returnedCorrection,
  monthSelection,
  requestedMonth,
  type MonthQuery,
} from "@/components/attendance/month";
import { MonthHeader } from "@/components/attendance/month-header";
import { duration, shortDate } from "@/components/attendance/time";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "../header";
import { selfServiceIdentity } from "@/lib/authz";
import { redirect } from "next/navigation";
import { db, loadCompanyFeatures } from "@/lib/data";
import { Clock } from "./clock";

export const metadata = { title: "勤怠" };

function Approvals({ rows }: { rows: Awaited<ReturnType<typeof listPendingCorrections>> }) {
  if (!rows.length) return null;
  return (
    <section aria-labelledby="waiting-title" className="mt-5">
      <h2 id="waiting-title" className="mb-2 font-bold">
        承認する申請 {rows.length} 件
      </h2>
      <ul className="divide-y divide-border border-y border-border">
        {rows.map((row) => {
          const title = `${shortDate(fromDbDate(row.workDate), true)}の修正`;
          return (
            <li key={row.id} className="flex min-h-11 items-center justify-between gap-3 px-1 py-2">
              <div className="min-w-0 break-words">
                <p className="text-sm font-semibold">{row.employee.name}</p>
                <p className="text-xs text-muted">{title}</p>
              </div>
              <ButtonLink
                className="min-h-11"
                href={`/me/attendance/corrections/${row.id}`}
                aria-label={`${row.employee.name} ${title}を開く`}
              >
                開く
              </ButtonLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default async function AttendancePage({
  searchParams,
}: {
  searchParams: Promise<Awaited<MonthQuery["searchParams"]> & { edit?: string }>;
}) {
  const features = await loadCompanyFeatures();
  if (!features.attendance) redirect("/me");
  const actor = await selfServiceIdentity();
  const employeeId = actor.employeeId;
  const prisma = await db();
  const waiting = await listPendingCorrections(prisma, actor.id);
  if (!employeeId)
    return (
      <div className="max-w-2xl">
        <SelfServiceHeader title="勤怠" meta="記録対象外" />
        <Approvals rows={waiting} />
      </div>
    );
  const now = new Date();
  const today = todayInJapan(now);
  const { month: requested, edit } = await searchParams;
  const month = requestedMonth(requested);
  const [clock, row, approval] = await Promise.all([
    loadPunchClock(prisma, { employeeId, actor, now }),
    loadOwnAttendance(prisma, { employeeId, actor, month, today }),
    actor.role !== "employee" ? resolveRequestApproval(prisma, actor.id) : null,
  ]);
  const selection = monthSelection(row.month, today, row.terms.wageClosingDay);

  const { days, attendance } = monthSummary({ days: row.records, details: row.days }, today);
  const target =
    typeof edit === "string" &&
    isCalendarDate(edit) &&
    days.find((day) => day.workDate === edit && day.editable);
  const returned = target && returnedCorrection(target);
  const previous = returned && (await getAttendanceCorrection(prisma, returned.id, actor));
  const initialEdit =
    target &&
    previous &&
    previous.editMonth === row.month &&
    previous.dayRevision === target.revision
      ? {
          row: { ...target, day: previous.after, source: "correction" as const },
          reason: previous.reason,
        }
      : undefined;
  const contact = row.closed
    ? (approval ??
      (await resolveRequestApproval(prisma, actor.id).catch((error) => {
        if (!(error instanceof SettingsError)) throw error;
        return null;
      })))
    : null;
  const approver =
    contact?.approverId &&
    (await prisma.user.findUnique({
      where: { id: contact.approverId },
      select: { name: true, email: true },
    }));
  const { workedMinutes, overtimeMinutes } = totals(row.days);
  return (
    <div className="max-w-2xl">
      <SelfServiceHeader title="勤怠" />
      <Clock clock={clock} today={today} />
      <Approvals rows={waiting} />
      <MonthHeader
        selection={{ ...selection, period: row.period }}
        href="/me/attendance"
        meta={`出勤 ${attendance} 日・労働 ${duration(workedMinutes)}・時間外 ${duration(overtimeMinutes)}`}
      />
      {row.closed && (
        <p className="mb-3 text-sm font-bold">
          締め済みのため修正を申請できません
          {approver && (
            <>
              <br />
              直す所があるときは {userDisplayName(approver)} に連絡してください
            </>
          )}
        </p>
      )}
      <DayList
        key={edit && initialEdit ? edit : row.month}
        initialEdit={initialEdit}
        paidLeave={features.paidLeave}
        details={row.days}
        days={days}
        today={today}
        terms={row.terms}
        approvalSkipped={approval?.kind === "skipped"}
      />
    </div>
  );
}
