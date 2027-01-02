import { monthSummary, totals } from "@niho-finance/db";
import { previewAttendanceClosing, loadOvertimeLimits } from "@niho-finance/db";
import Link from "next/link";
import { overtimeLabel, type MonthQuery } from "@/components/attendance/month";
import { MonthHeader } from "@/components/attendance/month-header";
import { duration } from "@/components/attendance/time";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableHead, TableRow, Td, Th } from "@/components/ui/table";
import { loadCompanyFeatures } from "@/lib/data";
import { payrollVisibility, requirePageRole } from "@/lib/authz";
import { WorkforceHeader } from "@/components/attendance/workforce-header";
import { ExportButton } from "./export-button";
import { ConfirmedPay, ClosingButton, ReopenButton } from "./closing";
import { attendanceMonth } from "./data";

export const metadata = { title: "勤怠" };

const columns = {
  columns: "minmax(0,2fr) repeat(6,minmax(0,1fr)) minmax(11.5rem,1.5fr)",
  mobileColumns: "repeat(3,minmax(0,1fr))",
};
const labels = ["出勤日数", "労働時間", "時間外", "未記録", "確認が必要", "申請中"];

export default async function AttendancePage({ searchParams }: MonthQuery) {
  await requirePageRole("accountant");
  const { prisma, actor, today, selection } = await attendanceMonth(searchParams);
  const { month } = selection;
  const [{ employees: rows, payMonth }, limits] = await Promise.all([
    previewAttendanceClosing(prisma, { actor, month }),
    loadOvertimeLimits(prisma, { actor, month }),
  ]);
  const period = rows.find((r) => !r.closed)?.period ?? rows[0]?.period ?? selection.period;
  const payment = rows.every((r) => r.closed) ? (rows[0]?.payMonth ?? payMonth) : payMonth;
  const candidates = rows
    .filter((row) => !row.closed)
    .map(
      ({ id, version, name, period, summary, reasons, warnings, imported, confirmed, prior }) => ({
        id,
        version,
        name,
        period,
        summary,
        reasons,
        warnings,
        imported,
        confirmed,
        prior,
      }),
    );
  const [{ payrollDetail }, features] = await Promise.all([
    payrollVisibility(),
    loadCompanyFeatures(),
  ]);
  return (
    <>
      {await WorkforceHeader({
        title: "勤怠",
        section: "attendance",
        actions: (
          <>
            {rows.length > 0 && <ExportButton month={month} />}
            <ButtonLink className="min-h-11" href="/attendance/settings">
              勤怠の設定
            </ButtonLink>
          </>
        ),
      })}
      <MonthHeader
        selection={{ ...selection, period }}
        href="/attendance"
        meta={features.payroll ? Number(payment.slice(5)) + " 月の支給に反映" : undefined}
        actions={
          <ClosingButton payroll={features.payroll} rows={candidates} month={month} today={today} />
        }
      />
      {rows.length ? (
        <Table label="勤怠">
          <TableHead {...columns}>
            <Th>従業員</Th>
            {labels.map((label) => (
              <Th key={label} align="right">
                {label}
              </Th>
            ))}
            <Th>
              <span className="pl-4">状態</span>
            </Th>
          </TableHead>
          {rows.map((row) => {
            const { attendance, missing, check, pending } = monthSummary(
              { days: row.records, details: row.days },
              today,
            );
            const actual = totals(row.days);
            const values = [
              attendance,
              duration(actual.workedMinutes),
              duration(actual.overtimeMinutes),
              missing,
              check,
              pending,
            ];
            const warning = overtimeLabel(
              limits.find((r) => r.employeeId === row.id)?.limits ?? [],
            );
            return (
              <TableRow key={row.id} {...columns} className="relative min-h-11">
                <Td className="col-span-3 md:col-span-1">
                  <Link
                    className="flex min-h-11 items-center break-all font-bold after:absolute after:inset-0"
                    href={`/attendance/${row.id}?month=${selection.month}`}
                  >
                    {row.name}
                  </Link>
                  {warning && <span className="block text-sm text-danger">{warning}</span>}
                </Td>
                {values.map((value, index) => (
                  <Td key={labels[index]} align="right" className="max-md:text-left">
                    <span className="block text-xs text-muted md:hidden">{labels[index]}</span>
                    {value}
                  </Td>
                ))}
                <Td className="col-span-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 md:col-span-1 md:pl-4">
                  {row.closed ? "締め済み" : "未締め"}
                  {features.payroll && row.closed && row.payMonth !== payment && (
                    <span className="text-xs">{Number(row.payMonth.slice(5))}月支給</span>
                  )}
                  {features.payroll && row.closed && row.confirmed && row.applied && (
                    <ConfirmedPay row={row} canOpen={payrollDetail} />
                  )}
                  {row.canReopen && <ReopenButton id={row.id} month={month} name={row.name} />}
                </Td>
              </TableRow>
            );
          })}
        </Table>
      ) : (
        <EmptyState
          title="記録対象の従業員がいません"
          action={
            (!features.payroll || payrollDetail) && (
              <ButtonLink
                className="min-h-11"
                href={features.payroll ? "/payroll/employees?add=1" : "/employees?add=1"}
              >
                従業員を登録する
              </ButtonLink>
            )
          }
        />
      )}
    </>
  );
}
