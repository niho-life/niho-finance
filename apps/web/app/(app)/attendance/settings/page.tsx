import { yearMonthOf } from "@niho-finance/payroll";
import {
  payMonthFor,
  todayInJapan,
  listAttendanceEmployees,
  listCompanyHolidays,
} from "@niho-finance/db";
import Link from "next/link";
import { loadCompanyFeatures } from "@/lib/data";
import { requirePageRole } from "@/lib/authz";
import { WorkforceHeader } from "@/components/attendance/workforce-header";
import { attendanceData } from "../data";
import { CompanySettings } from "./company-settings";

export const metadata = { title: "勤怠の設定" };

export default async function AttendanceSettingsPage() {
  await requirePageRole("accountant");
  const { prisma, actor, settings } = await attendanceData();
  const [holidays, employees, payment, features] = await Promise.all([
    listCompanyHolidays(prisma, actor),
    listAttendanceEmployees(prisma, actor),
    payMonthFor(prisma, yearMonthOf(todayInJapan()), settings),
    loadCompanyFeatures(),
  ]);
  return (
    <>
      <WorkforceHeader
        title="勤怠の設定"
        section="attendance"
        back={{ href: "/attendance", label: "勤怠" }}
      />
      <CompanySettings
        payroll={features.payroll}
        offset={payment.offset}
        settings={settings}
        holidays={holidays}
      />
      {employees.length > 0 && (
        <section className="mt-8 max-w-xl">
          <h2 className="font-bold">個人の設定</h2>
          {employees.map((employee) => (
            <Link
              key={employee.id}
              className="flex min-h-11 items-center justify-between gap-2 border-b border-border py-2"
              href={`/attendance/${employee.id}`}
            >
              <span className="break-all">{employee.name}</span>
              <span className="shrink-0 text-sm text-muted">
                {employee.recordsAttendance ? "記録対象" : "記録対象外"} ›
              </span>
            </Link>
          ))}
        </section>
      )}
    </>
  );
}
