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
    listEmployees(prisma),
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
      <section
        aria-labelledby="payroll-table-status"
        className="mt-8 rounded-card border border-border bg-surface px-4 py-3"
      >
        <h2 id="payroll-table-status" className="font-bold">
          法定表の登録状況
        </h2>
        <p className="mt-1 text-sm text-muted">
          表が未登録の対象月は給与を確定できません。表の登録は運用担当が行います。
        </p>
        <ul className="mt-3 divide-y divide-border">
          {!kenpoPrefecture ? <li className="py-2 text-sm">健康保険 · 支部を選ぶと表示</li> : null}
          {!employmentInsuranceBusiness ? (
            <li className="py-2 text-sm">雇用保険 · 業種を選ぶと表示</li>
          ) : null}
          {months.map((month) => (
            <li key={month} className="flex flex-wrap justify-between gap-2 py-2 text-sm">
              <strong>{yearMonthLabel(month)}分</strong>
              <span>
                {kenpoPrefecture ? (
                  <>
                    健康保険{" "}
                    {tableStatus((period) => findKenpoTable(period, kenpoPrefecture), month)} ·{" "}
                  </>
                ) : null}
                厚生年金 {tableStatus(findPensionTable, month)}
                {employmentInsuranceBusiness ? (
                  <>
                    {" "}
                    · 雇用保険{" "}
                    {tableStatus(
                      (period) => findEmploymentInsuranceTable(period, employmentInsuranceBusiness),
                      month,
                    )}
                  </>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
