import { loadEmployeeAttendance } from "@niho-finance/db";
import { notFound } from "next/navigation";
import { DayList } from "@/components/attendance/day-list";
import { monthSummary, type MonthQuery } from "@/components/attendance/month";
import { MonthHeader } from "@/components/attendance/month-header";
import { duration } from "@/components/attendance/time";
import { requirePageRole } from "@/lib/authz";
import { PayrollHeader } from "../../payroll/_components/payroll-header";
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
  const row = await loadEmployeeAttendance(prisma, { actor, employeeId, month: selection.month });
  if (!row) notFound();
  const { days, attendance, worked } = monthSummary(row, today);
  return (
    <>
      <PayrollHeader
        title="勤怠"
        meta={row.name}
        section="attendance"
        back={{ href: `/attendance?month=${selection.month}`, label: "勤怠一覧" }}
      />
      <EmployeeSettings
        employeeId={employeeId}
        terms={row.terms}
        individual={row.individual}
        recordsAttendance={row.recordsAttendance}
      />
      <MonthHeader
        selection={selection}
        href={`/attendance/${employeeId}`}
        meta={`出勤 ${attendance} 日・労働 ${duration(worked)}`}
      />
      <DayList days={days} terms={row.terms} employeeId={employeeId} today={today} />
    </>
  );
}
