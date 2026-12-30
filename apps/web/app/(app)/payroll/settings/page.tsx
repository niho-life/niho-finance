import { requirePageRole } from "@/lib/authz";
import { getPayrollSettings, listEmployees, listPayrollAllowances } from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import { PayrollHeader } from "../_components/payroll-header";
import { db } from "@/lib/data";
import { PayrollSettingsForm } from "./settings-form";
import {
  findEmploymentInsuranceTable,
  findKenpoTable,
  findPensionTable,
  PayrollTableMissingError,
  shiftYearMonth,
  yearMonthLabel,
  yearMonthOf,
  type YearMonth,
} from "@niho-finance/payroll";
import { todayInJapan } from "@niho-finance/db";

export const metadata = { title: "給与の設定" };

export default async function PayrollSettingsPage() {
  await requirePageRole("payroll");
  const prisma = await db();
  const [settings, allowances, employees, latestRun] = await Promise.all([
    getPayrollSettings(prisma),
    listPayrollAllowances(prisma, true),
    listEmployees(prisma, { payrollDetail: true }),
    prisma.payrollRun.findFirst({
      orderBy: { payMonth: "desc" },
      select: { residentTaxSpecialDue: true },
    }),
  ]);
  const today = todayInJapan();
  const firstMonth = yearMonthOf(today);
  const { kenpoPrefecture, employmentInsuranceBusiness } = settings;
  const tableStatus = (check: (month: YearMonth) => unknown, month: YearMonth) => {
    try {
      check(month);
      return "登録済み";
    } catch (error) {
      if (!(error instanceof PayrollTableMissingError)) throw error;
      return "未登録 · 運用担当の表登録待ち";
    }
  };
  const months = [firstMonth, shiftYearMonth(firstMonth, 1), shiftYearMonth(firstMonth, 2)];
  return (
    <>
      <PayrollHeader
        section="settings"
        title="給与の設定"
        back={{ href: "/payroll", label: "給与" }}
      />
      <section
        aria-labelledby="payroll-table-status"
        className="mb-5 rounded-card border border-border bg-surface px-4 py-3"
      >
        <h2 id="payroll-table-status" className="font-bold">
          法定表の登録状況
        </h2>
        <p className="mt-1 text-sm text-muted">
          表が未登録の対象月は給与を確定できません。表の登録は運用担当が行います。
        </p>
        <ul className="mt-3 divide-y divide-border">
          {months.map((month) => (
            <li key={month} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
              <strong>{yearMonthLabel(month)}分</strong>
              <span>
                健康保険{" "}
                {kenpoPrefecture
                  ? tableStatus((period) => findKenpoTable(period, kenpoPrefecture), month)
                  : "未設定"}{" "}
                · 厚生年金 {tableStatus(findPensionTable, month)} · 雇用保険{" "}
                {employmentInsuranceBusiness
                  ? tableStatus(
                      (period) => findEmploymentInsuranceTable(period, employmentInsuranceBusiness),
                      month,
                    )
                  : "未設定"}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <PayrollSettingsForm
        month={firstMonth}
        settings={{
          ...settings,
          residentTaxSpecialDue:
            settings.residentTaxSpecialDue ?? latestRun?.residentTaxSpecialDue ?? false,
        }}
        employees={employees
          .filter(({ isActive }) => isActive)
          .map(({ id, name }) => ({ id, name }))}
        allowances={allowances.map(({ employeeAllowances, ...allowance }) => ({
          ...allowance,
          employeeAllowances: employeeAllowances.map(({ employeeId, amount }) => ({
            employeeId,
            amount: formatYenInput(amount),
          })),
        }))}
      />
    </>
  );
}
