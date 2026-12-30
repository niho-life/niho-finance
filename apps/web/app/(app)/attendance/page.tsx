import { listAttendanceMonth } from "@niho-finance/db";
import Link from "next/link";
import { monthSummary, type MonthQuery } from "@/components/attendance/month";
import { MonthHeader } from "@/components/attendance/month-header";
import { duration } from "@/components/attendance/time";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { payrollVisibility, requirePageRole } from "@/lib/authz";
import { PayrollHeader } from "../payroll/_components/payroll-header";
import { attendanceMonth } from "./data";

export const metadata = { title: "勤怠" };

const columns = {
  columns: "minmax(0,2fr) 1fr 1fr 1fr 1.2fr 1fr",
  mobileColumns: "repeat(3,minmax(0,1fr))",
};
const labels = ["出勤日数", "労働時間", "未記録", "確認が必要", "申請中"];

export default async function AttendancePage({ searchParams }: MonthQuery) {
  await requirePageRole("accountant");
  const { prisma, actor, today, selection } = await attendanceMonth(searchParams);
  const rows = await listAttendanceMonth(prisma, { actor, month: selection.month });
  const { payrollDetail } = await payrollVisibility();
  return (
    <>
      <PayrollHeader
        title="勤怠"
        section="attendance"
        actions={
          <ButtonLink className="min-h-11" href="/attendance/settings">
            勤怠の設定
          </ButtonLink>
        }
      />
      <MonthHeader selection={selection} href="/attendance" />
      {rows.length ? (
        <Table label="勤怠">
          <TableHead {...columns}>
            <Th>従業員</Th>
            {labels.map((label) => (
              <Th key={label} align="right">
                {label}
              </Th>
            ))}
          </TableHead>
          {rows.map((row) => {
            const { attendance, worked, missing, check, pending } = monthSummary(row, today);
            const values = [attendance, worked && duration(worked), missing, check, pending];
            return (
              <TableRow key={row.employeeId} {...columns} className="relative min-h-11">
                <Td className="col-span-3 md:col-span-1">
                  <Link
                    className="flex min-h-11 items-center break-all font-bold after:absolute after:inset-0"
                    href={`/attendance/${row.employeeId}?month=${selection.month}`}
                  >
                    {row.name}
                  </Link>
                </Td>
                {values.map((value, index) => (
                  <Td key={labels[index]} align="right" className="max-md:text-left">
                    <span className="block text-xs text-muted md:hidden">{labels[index]}</span>
                    {value || <span className="text-muted-2">—</span>}
                  </Td>
                ))}
              </TableRow>
            );
          })}
        </Table>
      ) : (
        <EmptyState
          title="記録対象の従業員がいません"
          action={
            <>
              {payrollDetail && (
                <ButtonLink className="min-h-11" href="/payroll/employees?add=1">
                  従業員を登録する
                </ButtonLink>
              )}
              <ButtonLink className="min-h-11" href="/attendance/settings">
                勤怠を設定する
              </ButtonLink>
            </>
          }
        />
      )}
    </>
  );
}
