import { expect, it } from "vitest";
import {
  bonusInputOf,
  calculateBonus,
  calculatePayroll,
  payrollBreakdown,
  payrollInputOf,
} from "@niho-finance/payroll";
import { payrollEmployee } from "../src/operations/payroll";

it("月給・賞与・年末調整の支給と控除の内訳が確定額に一致する", () => {
  const insurance = { kenpoPrefecture: "14", employmentInsuranceBusiness: "general" } as const;
  const person = { employeeId: "E-1", name: "架空の従業員", kind: "employee" as const };
  const coverage = { health: true, care: false, pension: true, employment: true };
  const taxColumn = { column: "kou" as const, dependents: 0 };
  const allowance = {
    kind: "deduction" as const,
    fixed: false,
    socialInsurance: false,
    employmentInsurance: false,
  };
  const breakdown = payrollBreakdown(
    300000n,
    10000n,
    [
      { ...allowance, id: "A-1", name: "欠勤控除", taxable: true, amount: 12000n },
      { ...allowance, id: "A-2", name: "食事代", taxable: false, amount: 3000n },
    ],
    { mode: "none", days: 1, total: 1 },
  );
  const monthly = (incomeTax: bigint) => {
    const item = {
      ...person,
      adjustmentNote: incomeTax ? "年末調整の還付" : null,
      input: {
        breakdown,
        taxablePay: breakdown.taxablePay,
        nonTaxablePay: breakdown.nonTaxablePay,
        residentTax: 10000n,
        standardRemuneration: { health: 300000n, pension: 300000n },
        coverage,
        taxColumn,
        adjustments: { incomeTax, socialInsurance: 0n },
      },
    };
    const input = payrollInputOf({ paymentDate: "2026-12-25", premiumMonth: "2026-11" }, item);
    return payrollEmployee({ ...item, result: calculatePayroll(input, insurance) });
  };
  const bonus = {
    ...person,
    input: {
      bonus: 500000n,
      coverage,
      taxColumn,
      previousMonth: { pay: 250000n, incomeTax: 5000n },
      priorHealthStandardBonus: 0n,
      filing: null,
    },
  };
  const input = bonusInputOf({ paymentDate: "2026-12-10", calcPeriodOver6Months: false }, bonus);
  const salary = monthly(0n);
  const adjusted = monthly(-20000n);
  const award = payrollEmployee({ ...bonus, result: calculateBonus(input, insurance) });
  for (const row of [salary, adjusted, award]) {
    expect(row.pay.reduce((sum, line) => sum + line.amount, 0)).toBe(row.grossPay);
    expect(row.deductions.reduce((sum, line) => sum + line.amount, 0)).toBe(row.totalDeductions);
  }
  expect(salary.pay).toContainEqual({ name: "欠勤控除", amount: -12000 });
  expect(salary.pay).toContainEqual({ name: "通勤手当", amount: 10000 });
  expect(salary.deductions).toContainEqual({ name: "食事代", amount: 3000 });
  expect(adjusted.deductions).toContainEqual({ name: "所得税調整", amount: -20000 });
});
