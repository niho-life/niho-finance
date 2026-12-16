import { requirePageRole } from "@/lib/authz";
import { getPayrollSettings, listEmployees, listPayrollAllowances } from "@niho-finance/db";
import { formatYenInput } from "@niho-finance/ledger";
import { PayrollHeader } from "../_components/payroll-header";
import { db } from "@/lib/data";
import { PayrollSettingsForm } from "./settings-form";

export const metadata = { title: "給与の設定" };

export default async function PayrollSettingsPage() {
  await requirePageRole("accountant");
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
  return (
    <>
      <PayrollHeader
        section="settings"
        title="給与の設定"
        back={{ href: "/payroll", label: "給与" }}
      />
      <PayrollSettingsForm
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
