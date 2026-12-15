import {
  aggregateSocialInsurance,
  calculatePayroll,
  determineStandardRemuneration,
  findKenpoTable,
  findPensionTable,
  floorToYen,
} from "@niho-finance/payroll";
import { describe, expect, it } from "vitest";
import { estimateCashPlanHiringCost } from "../src/cash-plan-payroll";

describe("planning salary", () => {
  it("matches the payroll calculator's employer premiums for the same grade and pay", () => {
    const month = "2026-12";
    const salary = 300_000n;
    const grade = determineStandardRemuneration(
      { kenpo: findKenpoTable(month), pension: findPensionTable(month) },
      salary,
    );
    const result = calculatePayroll({
      paymentDate: "2026-12-25",
      premiumMonth: month,
      taxablePay: salary,
      nonTaxablePay: 0n,
      residentTax: 0n,
      worker: "employee",
      taxColumn: { column: "kou", dependents: 0 },
      coverage: { health: true, care: false, pension: true, employment: true },
      standardRemuneration: { health: grade.health.smr, pension: grade.pension.smr },
    });
    expect(estimateCashPlanHiringCost(month, salary, true)).toBe(
      aggregateSocialInsurance([result.socialInsurance]).employerTotal +
        floorToYen(result.employmentInsurance!.employer),
    );
  });

  it("projects employer cost using the latest registered rate when the month is not covered", () => {
    expect(estimateCashPlanHiringCost("2030-07", 300_000n, true)).toBeGreaterThan(0n);
  });
});
