import { describe, expect, it } from "vitest";
import { assessConsumptionTax, consumptionTaxPeriods } from "../src";

const first = { id: "first", no: 1, startDate: "2026-11-02", endDate: "2027-03-31" } as const;
const second = { id: "second", no: 2, startDate: "2027-04-01", endDate: "2028-03-31" } as const;
const third = { id: "third", no: 3, startDate: "2028-04-01", endDate: "2029-03-31" } as const;

describe("assessment of consumption tax liability", () => {
  it("has no specific period when the preceding establishment year is shorter than seven months", () => {
    const periods = consumptionTaxPeriods(second, [first, second]);
    expect(periods).toEqual({ basis: [], specific: null });
    expect(assessConsumptionTax(periods, false, () => 20_000_000n).taxable).toBe(false);
    expect(assessConsumptionTax(periods, true, () => 0n)).toMatchObject({
      taxable: true,
      registered: true,
    });
  });

  it("rounds a partial month up and annualizes the basis", () => {
    const periods = consumptionTaxPeriods(third, [first, second, third]);
    const estimate = assessConsumptionTax(periods, false, (range) =>
      range.yearId === first.id ? 4_500_000n : 0n,
    );
    expect(estimate.basis).toMatchObject({
      months: 5,
      annualized: 10_800_000n,
      exceedsLimit: true,
    });
    expect(estimate.taxable).toBe(true);
    expect(periods.specific).toEqual({
      yearId: "second",
      startDate: "2027-04-01",
      endDate: "2027-09-30",
    });
  });

  it("includes a short year starting on the last day of the basis range", () => {
    const short = { id: "short", no: 1, startDate: "2027-03-31", endDate: "2027-03-31" } as const;
    const second = { id: "second", no: 2, startDate: "2027-04-01", endDate: "2028-03-31" } as const;
    const target = { id: "target", no: 3, startDate: "2028-04-01", endDate: "2029-03-31" } as const;
    const periods = consumptionTaxPeriods(target, [short, second]);
    expect(periods.basis).toEqual([
      { yearId: short.id, startDate: short.startDate, endDate: short.endDate },
    ]);
    expect(assessConsumptionTax(periods, false, () => 1_000_000n).basis).toMatchObject({
      months: 1,
      annualized: 12_000_000n,
      exceedsLimit: true,
    });
  });

  it("checks the specific period without annualizing it or taxing the threshold itself", () => {
    const periods = consumptionTaxPeriods(third, [first, second]);
    const sales =
      (amount: bigint) =>
      ({ yearId }: { yearId: string }) =>
        yearId === second.id ? amount : 0n;
    expect(assessConsumptionTax(periods, false, sales(10_000_000n)).taxable).toBe(false);
    expect(assessConsumptionTax(periods, false, sales(10_000_001n)).taxable).toBe(true);
  });

  it.each([
    ["2027-03-31", "2026-09-30"],
    ["2027-03-20", "2026-09-20"],
  ] as const)(
    "ends a partial-month first year's specific period at its closing day (%s)",
    (endDate, expected) => {
      const midMonth = { ...first, startDate: "2026-04-15", endDate } as const;
      const periods = consumptionTaxPeriods(second, [midMonth]);
      expect(periods.specific).toEqual({
        yearId: first.id,
        startDate: midMonth.startDate,
        endDate: expected,
      });
    },
  );

  it("judges 第 2 期 by the first half of a first year longer than seven months", () => {
    const longFirst = {
      id: "first",
      no: 1,
      startDate: "2026-11-10",
      endDate: "2027-09-30",
    } as const;
    const next = { id: "second", no: 2, startDate: "2027-10-01", endDate: "2028-09-30" } as const;
    const periods = consumptionTaxPeriods(next, [longFirst]);
    expect(periods).toMatchObject({
      basis: [],
      specific: { yearId: longFirst.id, startDate: "2026-11-10", endDate: "2027-04-30" },
    });
    expect(assessConsumptionTax(periods, false, () => 10_000_001n).taxable).toBe(true);
    expect(assessConsumptionTax(periods, false, () => 10_000_000n).taxable).toBe(false);
  });

  it("uses the adjusted end to tell whether two months remain", () => {
    const midMonth = { ...first, startDate: "2026-04-15", endDate: "2026-11-30" } as const;
    expect(consumptionTaxPeriods(second, [midMonth]).specific?.endDate).toBe("2026-09-30");
  });

  it("uses the earlier fiscal year as the source when there is a short preceding period", () => {
    const shortSecond = { ...second, endDate: "2027-10-31" } as const;
    const next = { ...third, startDate: "2027-11-01" } as const;
    expect(consumptionTaxPeriods(next, [first, shortSecond]).specific).toEqual({
      yearId: "first",
      startDate: first.startDate,
      endDate: first.endDate,
    });
  });
});

it("does not infer zero sales before a book starting in year 8", () => {
  const eighth = { ...second, no: 8 };
  const ninth = { ...third, no: 9 };
  const tenth = { id: "tenth", no: 10, startDate: "2029-04-01", endDate: "2030-03-31" } as const;
  const years = [ninth, eighth, tenth];
  for (const target of [eighth, ninth]) {
    expect(
      assessConsumptionTax(consumptionTaxPeriods(target, years), false, () => 0n),
    ).toMatchObject({ taxable: null, missingBefore: 8 });
  }
  expect(
    assessConsumptionTax(consumptionTaxPeriods(tenth, years), false, () => 11_000_000n),
  ).toMatchObject({ taxable: true, basis: { sales: 11_000_000n } });
});
