import { describe, expect, it } from "vitest";
import {
  assessConsumptionTax,
  consumptionTaxPeriods,
  allowsSmallPurchaseException,
  type PreBookSales,
} from "../src";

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

describe("前期が短期事業年度のときの特定期間", () => {
  it("前々期が基準期間なら特定期間にしない", () => {
    const year = { id: "year", no: 1, startDate: "2025-10-01", endDate: "2026-09-30" } as const;
    const half = { id: "half", no: 2, startDate: "2026-10-01", endDate: "2027-03-31" } as const;
    const next = { id: "next", no: 3, startDate: "2027-04-01", endDate: "2028-03-31" } as const;
    const periods = consumptionTaxPeriods(next, [year, half, next]);
    expect(periods).toMatchObject({ basis: [{ yearId: "year" }], specific: null });
    const assessment = assessConsumptionTax(periods, false, () => 120_000_000n);
    expect(allowsSmallPurchaseException(assessment)).toBe(false);
  });

  it.each([
    ["2027-05-30", null],
    ["2027-05-31", { startDate: "2026-11-02", endDate: "2027-03-31" }],
  ] as const)("6 か月以下の前々期は、前期が 2 か月以上のときだけ使う (%s)", (endDate, expected) => {
    const short = { ...second, endDate };
    const next = {
      id: "next",
      no: 3,
      startDate: endDate === "2027-05-30" ? "2027-05-31" : "2027-06-01",
      endDate: "2028-03-31",
    } as const;
    const { specific } = consumptionTaxPeriods(next, [first, short, next]);
    if (expected) expect(specific).toMatchObject({ yearId: "first", ...expected });
    else expect(specific).toBeNull();
  });
});

describe("期首資本金", () => {
  it.each([
    [10_000_000n, true],
    [9_990_000n, false],
    [null, null],
  ] as const)("第 1・2 期だけの判定に使う (%s)", (capital, expected) => {
    const years = [first, second, third];
    for (const target of [first, second]) {
      const assessment = assessConsumptionTax(
        consumptionTaxPeriods(target, years),
        false,
        () => 0n,
        capital,
      );
      expect(assessment.taxable).toBe(expected);
      if (capital === null) expect(assessment.missingCapital).toBe(true);
    }
    expect(
      assessConsumptionTax(consumptionTaxPeriods(third, years), false, () => 0n, capital),
    ).toMatchObject({ taxable: false });
  });

  it("登録と特定期間による課税は資本金の登録前も判定する", () => {
    const periods = consumptionTaxPeriods(second, [{ ...first, startDate: "2026-04-01" }]);
    expect(assessConsumptionTax(periods, true, () => 0n, null).taxable).toBe(true);
    expect(assessConsumptionTax(periods, false, () => 10_000_001n, null).taxable).toBe(true);
  });
});

describe("導入前の期", () => {
  const target = { ...third, no: 8 };
  const previous: PreBookSales = { ...second, no: 7, sales: 0n, specificSales: 0n, payroll: null };
  const preceding: PreBookSales = {
    ...first,
    no: 6,
    startDate: "2026-04-01",
    sales: 0n,
    specificSales: 0n,
    payroll: null,
  };
  const assess = (years: PreBookSales[]) =>
    assessConsumptionTax(consumptionTaxPeriods(target, [target], years), false, () => 0n);

  it("入力が揃えば少額特例を判定できる", () => {
    expect(allowsSmallPurchaseException(assess([]))).toBe(false);
    // 特定期間が 5,000 万円以下なら、基準期間が分からなくても対象
    expect(allowsSmallPurchaseException(assess([previous]))).toBe(true);
    expect(
      allowsSmallPurchaseException(assess([{ ...previous, specificSales: 50_000_001n }])),
    ).toBe(false);
    expect(allowsSmallPurchaseException(assess([previous, preceding]))).toBe(true);
  });
  it.each([
    [10_000_000n, false],
    [10_000_001n, true],
  ] as const)("前々期の課税売上高 %s", (sales, taxable) => {
    expect(assess([previous, { ...preceding, sales }]).taxable).toBe(taxable);
  });
  it.each([
    [10_000_000n, 10_000_000n, false],
    [10_000_000n, 10_000_001n, false],
    [10_000_001n, 10_000_000n, false],
    [10_000_001n, 10_000_001n, true],
    [10_000_001n, null, true],
  ] as const)("特定期間の売上 %s と給与 %s", (specificSales, payroll, taxable) => {
    expect(assess([{ ...previous, specificSales, payroll }, preceding]).taxable).toBe(taxable);
  });
  it("分かっている事実だけで課税と決まる場合は、足りない期があっても判定する", () => {
    const specificSales = 12_000_000n;
    expect(assess([{ ...previous, specificSales }])).toMatchObject({
      taxable: true,
      missingBefore: 8,
      missingBasis: true,
      basis: null,
    });
    expect(assess([previous])).toMatchObject({ taxable: null, missingBefore: 8 });
    const unknown = consumptionTaxPeriods(target, [target]);
    expect(assessConsumptionTax(unknown, true, () => 0n)).toMatchObject({
      taxable: true,
      missingBasis: true,
      missingSpecific: true,
    });
    // 基準期間が無い第 2 期から導入した会社は、期首の資本金で決まる
    const book = { ...second, id: "book" };
    const periods = consumptionTaxPeriods(book, [book]);
    expect(assessConsumptionTax(periods, false, () => 0n, 10_000_000n)).toMatchObject({
      taxable: true,
      missingSpecific: true,
    });
    expect(assessConsumptionTax(periods, false, () => 0n, 9_990_000n)).toMatchObject({
      taxable: null,
      missingBefore: 2,
    });
  });
  it("短期の前々期は年換算し、翌期の基準期間には前期を使う", () => {
    const years = [
      { ...previous, no: 2 },
      { ...preceding, no: 1, startDate: "2026-11-02" as const, sales: 4_500_000n },
    ];
    const book = { ...target, no: 3 };
    const periods = consumptionTaxPeriods(book, [book], years);
    expect(assessConsumptionTax(periods, false, () => 0n).basis?.annualized).toBe(10_800_000n);
    const next = {
      ...book,
      id: "next",
      no: 4,
      startDate: "2029-04-01" as const,
      endDate: "2030-03-31" as const,
    };
    const nextPeriods = consumptionTaxPeriods(next, [book], years);
    expect(assessConsumptionTax(nextPeriods, false, () => 1n)).toMatchObject({
      basis: { sales: 0n },
      specific: { sales: 1n },
    });
  });
});
