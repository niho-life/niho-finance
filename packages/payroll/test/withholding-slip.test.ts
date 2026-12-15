import { describe, expect, it } from "vitest";
import { summarizeWithholdingPayments, withholdingSlipPeriod, withholdingSlipTotals } from "../src";
import type { WithholdingSlipPayment } from "../src";

describe("源泉所得税の納付書", () => {
  it("counts October 2028 salaries and keeps bonuses and fee categories separate", () => {
    const salary = Array.from({ length: 10 }, (_, i): WithholdingSlipPayment => ({
      kind: "salary",
      recipient: `worker-${i}`,
      paidOn: "2028-10-25",
      pay: 250_000n,
      tax: 7_000n,
      gross: 253_000n,
    }));
    const payments: WithholdingSlipPayment[] = [
      ...salary,
      { kind: "bonus", recipient: "worker-0", paidOn: "2028-10-17", pay: 180_000n, tax: 10_000n },
      {
        kind: "officerBonus",
        recipient: "worker-9",
        paidOn: "2028-10-17",
        pay: 190_000n,
        tax: 12_000n,
      },
      {
        kind: "professional",
        recipient: "firm-0",
        paidOn: "2028-10-08",
        pay: 40_000n,
        tax: 4_084n,
      },
      {
        kind: "professional",
        recipient: "firm-0",
        paidOn: "2028-10-31",
        pay: 60_000n,
        tax: 6_126n,
      },
      { kind: "other", recipient: "artist-0", paidOn: "2028-10-20", pay: 50_000n, tax: 5_105n },
    ];
    const rows = summarizeWithholdingPayments(payments, false);
    expect(rows.find((r) => r.kind === "salary")).toMatchObject({
      headcount: 10,
      last: "2028-10-25",
      pay: 2_500_000n,
      gross: 2_530_000n,
      tax: 70_000n,
    });
    expect(rows.find((r) => r.kind === "professional")).toMatchObject({
      headcount: 1,
      last: "2028-10-31",
      pay: 100_000n,
      tax: 10_210n,
    });
    expect(rows.find((r) => r.kind === "other")).toMatchObject({ tax: 5_105n });
    expect(rows.find((r) => r.kind === "bonus")).toMatchObject({ tax: 10_000n });
    expect(rows.find((r) => r.kind === "officerBonus")).toMatchObject({ tax: 12_000n });
  });

  it("uses actual dates and monthly headcounts for the half year and applies the January refund", () => {
    const source = { kind: "salary", recipient: "worker", pay: 280_000n, tax: 0n } as const;
    expect(withholdingSlipPeriod("2028-H1")).toMatchObject({
      from: "2028-01",
      to: "2028-06",
      special: true,
    });
    expect(withholdingSlipPeriod("2028-13")).toBeNull();
    expect(withholdingSlipPeriod("0000-H1")).toBeNull();
    expect(withholdingSlipPeriod("9999-12")).toBeNull();
    const rows = summarizeWithholdingPayments(
      [
        { ...source, paidOn: "2028-01-25" },
        { ...source, paidOn: "2028-06-25" },
      ],
      true,
    );
    expect(rows[0]).toMatchObject({
      headcount: 2,
      pay: 560_000n,
      tax: 0n,
      first: "2028-01-25",
      last: "2028-06-25",
    });
    expect(withholdingSlipTotals(40_000n, 10_210n, [1_000n, -11_000n], 30_000n)).toEqual({
      shortage: 1_000n,
      excess: 11_000n,
      applied: 11_000n,
      taxDue: 40_210n,
    });
  });

  it("includes tax adjustments without counting a zero-pay recipient", () => {
    const rows = summarizeWithholdingPayments(
      [
        { kind: "salary", recipient: "paid", paidOn: "2028-10-25", pay: 250_000n, tax: 10_000n },
        { kind: "salary", recipient: "adjusted", paidOn: "2028-10-20", pay: 0n, tax: -1_000n },
      ],
      true,
    );
    expect(rows[0]).toMatchObject({
      headcount: 1,
      tax: 9_000n,
      first: "2028-10-25",
      last: "2028-10-25",
    });
  });
});
