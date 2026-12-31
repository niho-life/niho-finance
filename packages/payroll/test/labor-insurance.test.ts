import { parseCalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  calculateLaborYear,
  laborYearRates,
  laborDueDates,
  buildLaborPaymentEntry,
  type LaborInput,
  type LaborWage,
  estimateInitialLaborPremium,
  laborInsuranceYearEnd,
  projectLaborWages,
  WORKERS_COMPENSATION_INDUSTRIES,
  workersCompensationRate,
} from "../src";
import { ratio } from "../src/rational";

describe("初回の労働保険料", () => {
  it("保険年度末までの給与と対象者別の賃金で概算保険料を求める", () => {
    const start = parseCalendarDate("2028-11-01");
    const end = laborInsuranceYearEnd(start);
    expect(end).toBe("2029-03-31");
    expect(projectLaborWages(200_000n, start, end)).toBe(1_000_000n);
    expect(projectLaborWages(310_000n, parseCalendarDate("2029-03-17"), end)).toBe(150_000n);
    expect(WORKERS_COMPENSATION_INDUSTRIES).toHaveLength(55);
    expect(workersCompensationRate("98", parseCalendarDate("2026-04-01"))).toEqual(
      ratio(3n, 1000n),
    );
    expect(
      estimateInitialLaborPremium({
        laborWages: 1_000_999n,
        employmentWages: 600_500n,
        workersRate: ratio(3n, 1000n),
        employmentRate: ratio(15n, 1000n),
        employmentEmployeeRate: ratio(5n, 1000n),
      }),
    ).toEqual({
      laborBase: 1_000_000n,
      employmentBase: 600_000n,
      total: 12_000n,
      company: 9_000n,
      employee: 3_000n,
    });
  });
});

describe("年度更新", () => {
  const wages = (amount: bigint, extra: Partial<LaborWage> = {}): LaborWage => ({
    employeeId: "a",
    name: "架空甲",
    paymentDate: "2025-05-25",
    cutoff: "2025-04-30",
    insured: true,
    officer: false,
    prior: false,
    bonus: false,
    amount,
    withheld: 0n,
    ...extra,
  });
  const input: LaborInput = {
    year: 2026,
    since: null,
    wages: [wages(1_000_999n)],
    declared: 0n,
    adjustments: [],
    forecast: null,
    installments: false,
    refund: false,
    previousRates: laborYearRates(2025, "98", "general")!,
    rates: laborYearRates(2026, "98", "general")!,
  };
  const calculate = (patch: Partial<LaborInput> = {}) => calculateLaborYear({ ...input, ...patch });
  it("締め日の変更、年度境界、賞与、支給月、導入前を区別する", () => {
    const result = calculate({
      wages: [
        wages(1n, { paymentDate: "2025-04-25", cutoff: "2025-03-31" }),
        wages(2n, { paymentDate: "2026-04-25", cutoff: "2026-03-31" }),
        wages(4n, { paymentDate: "2026-03-25", cutoff: "2026-03-15" }),
        wages(8n, { paymentDate: "2025-04-25", cutoff: "2025-04-15" }),
        wages(16n, { paymentDate: "2025-06-25", cutoff: null, prior: true, insured: false }),
        wages(32n, { paymentDate: "2026-04-01", cutoff: "2026-03-31", bonus: true }),
        wages(64n, { paymentDate: "2026-03-31", cutoff: null, bonus: true }),
      ],
    });
    expect(result).toMatchObject({ laborWages: 94n, employmentWages: 78n });
    expect(result.persons[0]?.months.filter((row) => row.fallback)).toMatchObject([
      { month: "2025-06", prior: true },
    ]);
  });
  it("役員報酬を除き兼務役員の対象額と理由を検証する", () => {
    const officer = wages(900000n, { officer: true, employeeId: "b" });
    const rows = [...input.wages, officer];
    expect(calculate({ wages: rows }).laborWages).toBe(1_000_999n);
    const adjustment = { employeeId: "b", labor: 300000n, employment: 200000n, reason: "兼務分" };
    expect(calculate({ wages: rows, adjustments: [adjustment] })).toMatchObject({
      laborWages: 1_300_999n,
      employmentWages: 1_200_999n,
    });
    for (const change of [{ reason: " " }, { labor: 900001n }, { employment: 300001n }])
      expect(() => calculate({ wages: rows, adjustments: [{ ...adjustment, ...change }] })).toThrow(
        "兼務役員",
      );
  });
  it("月別人数は同月の賞与を重複させず、切り捨てて最低1人", () => {
    expect(calculate({ wages: [] })).toMatchObject({ workers: 1, insured: 1 });
    const rows = Array.from({ length: 3 }, (_, i) =>
      Array.from({ length: i === 2 ? 11 : 12 }, (_, month) =>
        wages(100n, {
          employeeId: String(i),
          insured: i !== 1,
          cutoff: parseCalendarDate(
            new Date(Date.UTC(2025, 3 + month, 15)).toISOString().slice(0, 10),
          ),
        }),
      ),
    ).flat();
    expect(
      calculate({
        wages: [...rows, wages(100n, { employeeId: "2", bonus: true, paymentDate: "2025-07-10" })],
      }),
    ).toMatchObject({ workers: 2, insured: 1 });
  });
  it("千円未満を落とした後の同額は合算率、別額は個別に切り捨てる", () => {
    const rates = {
      workersRate: ratio(35n, 10000n),
      employmentRate: ratio(135n, 10000n),
      employmentEmployeeRate: ratio(5n, 1000n),
    };
    const same = calculate({
      previousRates: rates,
      wages: [wages(1_001_001n), wages(998n, { insured: false })],
    });
    expect(same.final).toMatchObject({
      combined: true,
      total: 17017n,
      workers: 3503n,
      employment: 13514n,
    });
    expect(same.contribution).toBe(20n);
    const different = calculate({
      previousRates: rates,
      wages: [wages(1_001_001n), wages(2000n, { insured: false })],
    });
    expect(different.final).toMatchObject({
      combined: false,
      total: 17023n,
      workers: 3510n,
      employment: 13513n,
    });
  });
  it("両端を含む50〜200%は前年度の賃金を新年度の料率で計算する", () => {
    for (const amount of [500000n, 2000000n]) {
      const result = calculate({
        wages: [wages(1000000n)],
        forecast: { labor: amount, employment: amount },
      });
      expect(result.estimate.total).toBe(16500n);
      expect(result.final.total).toBe(17500n);
    }
    for (const amount of [499999n, 2000001n])
      expect(
        calculate({ wages: [wages(1000000n)], forecast: { labor: amount, employment: amount } })
          .labor,
      ).toBe(amount);
    expect(laborYearRates(2027, "98", "general")).toBeNull();
  });
  it("不足、充当、還付と超過額を精算する", () => {
    expect(calculate({ declared: 17000n })).toMatchObject({
      shortage: 500n,
      payments: [{ amount: 17020n }],
    });
    expect(calculate({ declared: 18000n })).toMatchObject({
      credit: 500n,
      payments: [{ amount: 16020n }],
    });
    expect(calculate({ declared: 18000n, refund: true })).toMatchObject({
      refund: 500n,
      payments: [{ amount: 16520n }],
    });
    expect(calculate({ declared: 35000n })).toMatchObject({
      credit: 16500n,
      refund: 1000n,
      payments: [{ amount: 20n }],
    });
  });
  it("延納の境界、端数、一般拠出金と不足額は第1期", () => {
    for (const [single, limit] of [
      [false, 400000n],
      [true, 200000n],
    ] as const) {
      const rates = {
        workersRate: ratio(1n, 1000n),
        employmentRate: ratio(0n),
        employmentEmployeeRate: ratio(0n),
      };
      if (!single) rates.employmentRate = ratio(1n, 1000n);
      const run = (amount: bigint) =>
        calculate({
          rates,
          previousRates: rates,
          installments: true,
          wages: [wages((amount * 1000n) / (single ? 1n : 2n), { insured: !single })],
        });
      expect(run(limit - 2n).split).toBe(false);
      expect(run(limit).split).toBe(true);
      for (const amount of [limit, limit + 2n, limit + 4n]) {
        const result = run(amount);
        const part = amount / 3n;
        expect(result.payments.map((p) => p.amount)).toEqual([
          amount - 2n * part + result.contribution + amount,
          part,
          part,
        ]);
      }
    }
    expect(laborDueDates(2026)).toEqual(["2026-07-10", "2026-11-02", "2027-02-01"]);
    expect(laborDueDates(2027)[0]).toBe("2027-07-12");
    expect(laborDueDates(2022)[0]).toBe("2022-07-11");
  });
  it("年度の途中に成立した会社の人数は成立以後の月数で割る", () => {
    const rows = [1, 2, 3].map((month) =>
      wages(100n, { cutoff: parseCalendarDate(`2026-0${month}-15`) }),
    );
    const two = [...rows, ...rows.map((row) => ({ ...row, employeeId: "b", insured: false }))];
    expect(calculate({ wages: two, since: "2026-01" })).toMatchObject({ workers: 2, insured: 1 });
    expect(calculate({ wages: two })).toMatchObject({ workers: 1, insured: 1 });
    expect(calculate({ wages: two, since: "2020-04" })).toMatchObject({ workers: 1 });
  });
  it("賃金の記録が無い月を、期間の途中でも示す", () => {
    const rows = [1, 3].map((month) =>
      wages(100n, { cutoff: parseCalendarDate(`2026-0${month}-15`) }),
    );
    expect(calculate({ wages: rows, since: "2026-01" }).missing).toEqual(["2026-02"]);
    expect(calculate({ wages: [], since: "2026-02" }).missing).toEqual(["2026-02", "2026-03"]);
    const february = (extra: Partial<LaborWage>) =>
      calculate({
        wages: [...rows, wages(100n, { cutoff: "2026-02-15", ...extra })],
        since: "2026-01",
      }).missing;
    expect(february({ bonus: true, paymentDate: "2026-02-10" })).toEqual(["2026-02"]);
    // 役員 brought over from before says nothing about the employees; a payroll run does.
    const officer = { employeeId: "b", officer: true };
    expect(february({ ...officer, prior: true })).toEqual(["2026-02"]);
    expect(february(officer)).toEqual([]);
  });
  it("雇用保険だけの会社に一般拠出金は掛からない", () => {
    const only = laborYearRates(2025, null, "general")!;
    expect(calculate({ previousRates: only }).contribution).toBe(0n);
    expect(calculate().contribution).toBe(20n);
  });
  it("納付の仕訳は各期で貸借一致し、預り金と前払費用を残さない", () => {
    const sum = (plans: ReturnType<typeof buildLaborPaymentEntry>[], code: string) =>
      plans
        .flatMap((plan) => plan.lines)
        .filter((l) => l.target.kind === "account" && l.target.accountCode === code)
        .reduce((total, l) => total + (l.side === "credit" ? -l.amount : l.amount), 0n);
    // 580,000 leaves a credit inside the first payment; 900,000 covers the second as well.
    for (const declared of [500000n, 580000n, 900000n])
      for (const refund of [false, true])
        for (const expensed of [false, true]) {
          const result = calculate({
            wages: [wages(30_001_000n, { withheld: 165_003n })],
            declared,
            refund,
            installments: true,
          });
          const priorEmployee = expensed ? 0n : 120_000n;
          const deposit = 165_000n;
          const plans = result.payments.map((_, index) =>
            buildLaborPaymentEntry(result, index + 1, { priorEmployee, deposit, expensed }),
          );
          expect(result).toMatchObject({ split: true, withheld: 165_003n });
          for (const plan of plans)
            expect(
              plan.lines.reduce((sum, l) => sum + (l.side === "credit" ? -l.amount : l.amount), 0n),
            ).toBe(0n);
          expect(sum(plans, "2300")).toBe(deposit);
          expect(sum(plans, "1350")).toBe(result.estimate.employee - priorEmployee);
          expect(sum(plans, "1300")).toBe(
            result.estimate.company - (expensed ? 0n : declared - priorEmployee),
          );
          expect(sum(plans, "5220")).toBe(
            result.final.total - deposit + result.contribution - (expensed ? declared : 0n),
          );
        }
  });
});
