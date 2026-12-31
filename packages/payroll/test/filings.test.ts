import { describe, expect, it } from "vitest";
import {
  assessRemuneration,
  assessmentExclusion,
  paymentBasisDays,
  periodCalendarDays,
  filingGrade,
  payRevisionCandidate,
  type MonthlyRemuneration,
} from "../src";

const pay = (month: MonthlyRemuneration["month"], total: bigint, fixed: bigint, baseDays = 20) => ({
  month,
  total,
  fixed,
  baseDays,
  health: 260_000n,
  pension: 260_000n,
  prorated: false,
});

describe("届出に使う年度データ", () => {
  it("uses the lower inclusive and upper exclusive grade limits in the table", () => {
    expect(filingGrade("2026-09", 249_999n, "14")).toMatchObject({
      health: { smr: 240_000n },
      pension: { smr: 240_000n },
    });
    expect(filingGrade("2026-09", 250_000n, "14")).toMatchObject({
      health: { smr: 260_000n },
      pension: { smr: 260_000n },
    });
  });

  it("needs three consecutive months from a fixed wage change and at least two grades in the same direction", () => {
    const rows = [
      pay("2026-04", 260_000n, 260_000n),
      pay("2026-05", 305_000n, 295_000n),
      pay("2026-06", 305_000n, 295_000n),
      pay("2026-07", 305_000n, 295_000n),
    ];
    expect(payRevisionCandidate("2026-06", rows, "14")).toBeNull();
    expect(payRevisionCandidate("2026-07", rows, "14")).toMatchObject({
      effective: "2026-08",
      average: 305_000n,
      computed: { health: { smr: 300_000n } },
    });
    expect(
      payRevisionCandidate(
        "2026-07",
        rows.map((row) => (row.month === "2026-06" ? { ...row, baseDays: 16 } : row)),
        "14",
      ),
    ).toBeNull();
    expect(
      payRevisionCandidate(
        "2026-07",
        rows.map((row) => ({ ...row, fixed: 260_000n })),
        "14",
      ),
    ).toBeNull();
  });
});

it("境界の全組合せで平均に使う月と従前額を選ぶ", () => {
  const days = [10, 11, 14, 15, 16, 17];
  for (const a of days)
    for (const b of days)
      for (const c of days) {
        const months = [
          pay("2026-04", 100001n, 100000n, a),
          pay("2026-05", 200001n, 200000n, b),
          pay("2026-06", 300000n, 300000n, c),
        ];
        for (const category of ["regular", "partTime", "specified"] as const) {
          const threshold =
            category === "specified"
              ? 11
              : category === "partTime" && Math.max(a, b, c) < 17
                ? 15
                : 17;
          const used = months.filter((row) => row.baseDays >= threshold);
          const result = assessRemuneration(months, category);
          expect(result.used).toEqual(used);
          expect(result.previous).toBe(!used.length);
          expect(result.average).toBe(
            used.length
              ? used.reduce((sum, row) => sum + row.total, 0n) / BigInt(used.length)
              : null,
          );
        }
      }
});
it("不明の月があれば平均も従前額も確定しない", () => {
  const months = [
    pay("2026-04", 200000n, 200000n),
    { ...pay("2026-05", 300000n, 300000n), baseDays: null },
  ];
  expect(assessRemuneration(months, "regular")).toEqual({
    baseDaysMissing: true,
    used: [],
    average: null,
    previous: false,
  });
});
it("途中入社で日割りになった月は、日数が足りても平均に入れない", () => {
  const months = [
    { ...pay("2026-04", 150000n, 300000n, 21), prorated: true },
    pay("2026-05", 300000n, 300000n),
    pay("2026-06", 310000n, 300000n),
  ];
  expect(assessRemuneration(months, "regular")).toMatchObject({ average: 305000n });
  const unknown = months.map((row) => (row.prorated ? { ...row, baseDays: null } : row));
  expect(assessRemuneration(unknown, "regular")).toMatchObject({
    average: 305000n,
    baseDaysMissing: false,
  });
});
it("締め日から計算期間の暦日数を求める", () => {
  expect(periodCalendarDays("2026-03-31")).toBe(31);
  expect(periodCalendarDays("2026-02-28")).toBe(28);
  expect(periodCalendarDays("2026-05-15")).toBe(30);
  expect(periodCalendarDays("2026-03-20")).toBe(28);
  expect(periodCalendarDays("2028-02-28")).toBe(31);
});
it("給与形態・欠勤・有給から支払基礎日数を求める", () => {
  const attendance = { scheduledDays: 21, absentDays: 2, attendedDays: 17, paidLeaveDays: 1.5 };
  expect(paymentBasisDays("monthly", 30, attendance)).toBe(19);
  expect(paymentBasisDays("monthly", 31, { ...attendance, absentDays: 0 })).toBe(31);
  expect(paymentBasisDays("monthly", 30, undefined)).toBe(30);
  for (const type of ["hourly", "daily"] as const) {
    expect(paymentBasisDays(type, 30, attendance)).toBe(18.5);
    expect(paymentBasisDays(type, 30, undefined)).toBeNull();
  }
});
it("随時改定は 3 か月とも 17 日、特定適用事業所の短時間労働者は 11 日", () => {
  for (const shortTime of ["regular", "partTime", "specified"] as const) {
    const min = shortTime === "specified" ? 11 : 17;
    const rows = [
      pay("2026-03", 260000n, 260000n),
      pay("2026-04", 320000n, 320000n, min),
      pay("2026-05", 320000n, 320000n, min),
      pay("2026-06", 320000n, 320000n, min),
    ].map((row) => ({ ...row, shortTime }));
    expect(payRevisionCandidate("2026-06", rows, "14")?.effective).toBe("2026-07");
    for (const row of rows.slice(1)) {
      row.baseDays--;
      expect(payRevisionCandidate("2026-06", rows, "14")).toBeNull();
      row.baseDays++;
    }
  }
});
it("提出不要の境界と申出を区別する", () => {
  expect(assessmentExclusion(2026, "2026-05-31", "2026-07-01", null, null)).toBeNull();
  expect(assessmentExclusion(2026, "2026-06-01", null, null, null)).toContain("資格取得");
  expect(assessmentExclusion(2026, "2026-01-01", "2026-06-30", null, null)).toContain("退職");
  expect(assessmentExclusion(2026, "2026-01-01", null, 7, null)).toContain("7 月");
  for (const month of [8, 9])
    expect(assessmentExclusion(2026, "2026-01-01", null, null, month)).toContain(`${month} 月`);
});
