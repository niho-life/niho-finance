import { describe, expect, it } from "vitest";
import {
  calculateFeeWithholding,
  feeWithholdingBaseForPayment,
  feeWithholdingDeadline,
  feeWithholdingForPayment,
} from "../src/withholding";

describe("fee withholding", () => {
  it.each([
    [999_999n, 102_099n],
    [1_000_000n, 102_100n],
    [1_000_001n, 102_100n],
    [1_100_000n, 122_520n],
  ])("applies the million-yen threshold and truncates %s yen once", (base, tax) => {
    expect(calculateFeeWithholding("creative", base)).toBe(tax);
    expect(calculateFeeWithholding("professional", base)).toBe(tax);
  });

  it("uses the separately stated net amount or otherwise the gross, and handles the judicial scrivener deduction", () => {
    expect(calculateFeeWithholding("creative", 100_000n)).toBe(10_210n);
    expect(calculateFeeWithholding("creative", 110_000n)).toBe(11_231n);
    expect(calculateFeeWithholding("judicial_scrivener", 10_000n)).toBe(0n);
    expect(calculateFeeWithholding("judicial_scrivener", 50_000n)).toBe(4_084n);
  });

  it("preserves the taxable base and an invoice override across split gross payments", () => {
    expect(feeWithholdingBaseForPayment(111n, 101n, 0n, 55n)).toBe(50n);
    expect(feeWithholdingBaseForPayment(111n, 101n, 55n, 56n)).toBe(51n);
    const plan = { kind: "creative" as const, total: 111n, base: 101n, override: 13n };
    expect(feeWithholdingForPayment({ ...plan, paidGross: 0n, gross: 55n })).toBe(6n);
    expect(feeWithholdingForPayment({ ...plan, paidGross: 55n, gross: 56n })).toBe(7n);
  });

  it("uses the semiannual deadlines only for approved eligible fees below ten staff", () => {
    expect(feeWithholdingDeadline("2028-06-30", "professional", true, 9).dueDate).toBe(
      "2028-07-10",
    );
    expect(feeWithholdingDeadline("2028-07-01", "professional", true, 9).dueDate).toBe(
      "2029-01-20",
    );
    expect(feeWithholdingDeadline("2028-12-31", "professional", true, 10).dueDate).toBe(
      "2029-01-10",
    );
    expect(feeWithholdingDeadline("2028-07-01", "professional", false, 9).dueDate).toBe(
      "2028-08-10",
    );
    expect(feeWithholdingDeadline("2028-07-01", "creative", true, 9).dueDate).toBe("2028-08-10");
  });
});
