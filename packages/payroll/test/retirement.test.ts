import { describe, expect, it } from "vitest";
import {
  retirementDeadlines,
  retirementEntry,
  retirementServiceYears,
  retirementTax,
} from "../src";

describe("退職手当", () => {
  const regular = {
    amount: 1_500_000n,
    years: 4,
    officer: false,
    disability: false,
    declared: true,
  };
  it("rounds service years up and exempts small payments", () => {
    expect(retirementServiceYears("2023-04-01", "2026-05-31")).toBe(4);
    expect(retirementServiceYears("2022-04-01", "2026-03-31")).toBe(4);
    expect(retirementTax(regular)).toMatchObject({
      deduction: 1_600_000n,
      taxable: 0n,
      incomeTax: 0n,
    });
  });
  it("computes national and local deductions on special officer and short-term payments", () => {
    expect(retirementTax({ ...regular, amount: 1_601_999n })).toMatchObject({
      taxable: 0n,
      incomeTax: 0n,
    });
    expect(retirementTax({ ...regular, years: 6, amount: 2_401_999n })).toMatchObject({
      taxable: 0n,
      incomeTax: 0n,
    });
    const tax = retirementTax({ ...regular, officer: true, amount: 6_000_000n });
    expect(tax).toMatchObject({
      category: "officer",
      taxable: 4_400_000n,
      incomeTax: 462_002n,
      municipalTax: 264_000n,
      prefecturalTax: 176_000n,
    });
    expect(retirementTax({ ...regular, amount: 6_000_000n })).toMatchObject({
      category: "short",
      taxable: 2_900_000n,
    });
    expect(retirementTax({ ...regular, declared: false }).incomeTax).toBe(306_300n);
    const balance = retirementEntry(6_000_000n, tax, "officer").lines.reduce(
      (sum, line) => sum + (line.side === "debit" ? line.amount : -line.amount),
      0n,
    );
    expect(balance).toBe(0n);
  });
  it("keeps the local payment monthly and the form due one month after retirement", () => {
    expect(retirementDeadlines("2026-06-30", "2026-05-31", false)).toMatchObject({
      income: { dueDate: "2026-07-10" },
      resident: "2026-07-10",
      certificate: "2026-06-30",
    });
    expect(retirementDeadlines("2026-07-01", "2026-06-30", true).income.dueDate).toBe("2027-01-20");
  });
});
