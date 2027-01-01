import { monthSummary, totals } from "@niho-finance/db";
import { previewAttendanceClosing, loadOvertimeLimits } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { DayList } from "@/components/attendance/day-list";
import { Summary, OvertimeSummary } from "@/components/attendance/summary";
import type { MonthQuery } from "@/components/attendance/month";
import { MonthHeader } from "@/components/attendance/month-header";
import { shortDate } from "@/components/attendance/time";
import { loadCompanyFeatures } from "@/lib/data";
import { payrollVisibility, requirePageRole } from "@/lib/authz";
import { WorkforceHeader } from "@/components/attendance/workforce-header";
import { ConfirmedPay } from "../closing";
import { attendanceMonth } from "../data";
import { EmployeeSettings } from "../settings/employee-settings";

export const metadata = { title: "勤怠" };

export default async function EmployeeAttendancePage({
  searchParams,
  params,
}: MonthQuery & { params: Promise<{ employeeId: string }> }) {
  await requirePageRole("accountant");
  const { employeeId } = await params;
  const { prisma, actor, today, selection } = await attendanceMonth(searchParams);
  const input = { actor, employeeId, month: selection.month };
  const [preview, limits] = await Promise.all([
    previewAttendanceClosing(prisma, input),
    loadOvertimeLimits(prisma, input),
  ]);
  const detail = preview.employees[0];
  if (!detail) notFound();
  const features = await loadCompanyFeatures();
  const { days } = monthSummary({ days: detail.records }, today);
  const overtime = limits.find((r) => r.employeeId === employeeId);
  return (
    <>
      <WorkforceHeader
        title="勤怠"
        meta={detail.name}
        section="attendance"
        back={{ href: `/attendance?month=${selection.month}`, label: "勤怠一覧" }}
      />
      <EmployeeSettings
        employeeId={employeeId}
        payroll={features.payroll}
        terms={detail.terms}
        individual={detail.individual}
        recordsAttendance={detail.recordsAttendance}
      />
      <MonthHeader
        selection={{ ...selection, period: detail.period }}
        href={`/attendance/${employeeId}`}
        meta={
          detail.closedOn &&
          "締め済み・" + shortDate(detail.closedOn) + "・" + (detail.closer ?? "")
        }
      />
      {features.payroll && detail.closed && detail.confirmed && detail.applied && (
        <ConfirmedPay row={detail} canOpen={(await payrollVisibility()).payrollDetail} />
      )}
      <Summary summary={{ ...detail.summary, ...totals(detail.days) }} />
      {overtime && <OvertimeSummary row={overtime} />}
      <DayList
        paidLeave={features.paidLeave}
        details={detail.days}
        days={days}
        terms={detail.terms}
        employeeId={employeeId}
        today={today}
      />
    </>
  );
}
