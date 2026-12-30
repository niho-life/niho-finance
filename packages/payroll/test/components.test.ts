import { describe, expect, it } from "vitest";
import {
  calculatePayroll,
  finalPayExtraPremiumMonth,
  payrollBreakdown,
  premiumDueForMonth,
  prorationFor,
  type AllowanceAmount,
} from "../src";

const insurance = { kenpoPrefecture: "14", employmentInsuranceBusiness: "general" } as const;

const weekdays = [1, 2, 3, 4, 5];

describe("月の途中の入退社", () => {
  it("includes the joining and leaving dates in both calendar and scheduled workday proration", () => {
    expect(prorationFor("2026-06", "2026-06-01", null, "calendar", weekdays)).toEqual({
      mode: "calendar",
      days: 30,
      total: 30,
    });
    expect(prorationFor("2026-06", "2026-06-15", null, "calendar", weekdays)).toEqual({
      mode: "calendar",
      days: 16,
      total: 30,
    });
    expect(prorationFor("2026-06", null, "2026-06-30", "calendar", weekdays)).toEqual({
      mode: "calendar",
      days: 30,
      total: 30,
    });
    const mid = prorationFor("2026-06", null, "2026-06-15", "calendar", weekdays);
    expect(mid).toEqual({ mode: "calendar", days: 15, total: 30 });
    expect(payrollBreakdown(300_001n, 0n, [], mid).basePay).toBe(150_000n);
    expect(prorationFor("2026-06", "2026-06-15", null, "workdays", weekdays, [19])).toEqual({
      mode: "workdays",
      days: 11,
      total: 21,
    });
    expect(prorationFor("2026-06", "2026-06-15", null, "workdays", weekdays, [19], [20])).toEqual({
      mode: "workdays",
      days: 12,
      total: 22,
    });
    expect(prorationFor("2026-06", "2026-06-15", null, "none", weekdays).days).toBe(1);
  });

  it("uses a full premium month on same-month acquisition and loss, even with next-month withholding", () => {
    expect(premiumDueForMonth("2026-06-15", "2026-06", "2026-06-01")).toBe(true);
    expect(premiumDueForMonth("2026-06-15", "2026-06", "2026-05-01")).toBe(false);
    expect(premiumDueForMonth("2026-06-30", "2026-06", "2026-05-01")).toBe(true);
    expect(premiumDueForMonth("2026-06-15", "2026-07", "2026-06-01")).toBe(false);
    expect(
      finalPayExtraPremiumMonth({
        payMonth: "2026-06",
        premiumTiming: "next_month",
        leftOn: "2026-06-15",
        insuredFrom: "2026-06-01",
      }),
    ).toBe("2026-06");
  });
});

it("prorates fixed pay and calculates the taxable, social insurance and employment insurance amounts independently", () => {
  const base = {
    kind: "payment",
    fixed: false,
    taxable: true,
    socialInsurance: true,
    employmentInsurance: true,
  } as const;
  const allowance: AllowanceAmount[] = [
    { ...base, id: "position", name: "役職手当", amount: 30_001n, fixed: true },
    {
      ...base,
      id: "reimbursement",
      name: "給付",
      amount: 5_000n,
      taxable: false,
      socialInsurance: false,
      employmentInsurance: false,
    },
    { ...base, id: "absence", name: "欠勤控除", kind: "deduction", amount: 3_000n },
    {
      ...base,
      id: "deduction",
      name: "その他控除",
      kind: "deduction",
      amount: 600n,
      taxable: false,
      socialInsurance: false,
      employmentInsurance: false,
    },
  ];
  const amounts = payrollBreakdown(
    300_000n,
    10_000n,
    allowance,
    prorationFor("2026-06", null, "2026-06-15", "calendar", weekdays),
  );
  expect(amounts).toMatchObject({
    basePay: 150_000n,
    commutePay: 5_000n,
    taxablePay: 162_000n,
    nonTaxablePay: 10_000n,
    employmentWages: 167_000n,
    socialRemuneration: 167_000n,
    fixedRemuneration: 340_001n,
    postTaxDeductions: 600n,
  });
  const input = {
    paymentDate: "2026-06-25",
    premiumMonth: "2026-06",
    worker: "employee",
    coverage: { health: true, care: false, pension: true, employment: true },
    standardRemuneration: { health: 300_000n, pension: 300_000n },
    taxColumn: { column: "kou", dependents: 0 },
    residentTax: 0n,
  } as const;
  const actual = calculatePayroll({ ...input, ...amounts }, insurance);
  const full = calculatePayroll(
    { ...input, taxablePay: 300_000n, nonTaxablePay: 10_000n },
    insurance,
  );
  expect(actual.socialInsurance).toEqual(full.socialInsurance);
  expect(actual.grossPay).toBe(172_000n);
  expect(actual.employmentInsurance?.employee).toBe(835n);
  expect(actual.withholdingBase).toBe(162_000n - full.socialInsurance.employeeTotal - 835n);
  expect(actual.netPay).toBe(
    172_000n - full.socialInsurance.employeeTotal - 835n - actual.incomeTax - 600n,
  );
});
