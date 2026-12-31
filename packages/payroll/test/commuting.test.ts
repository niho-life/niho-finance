import { expect, it } from "vitest";
import { splitCommute, payrollBreakdown, dailyCommute, type Commuting } from "../src";

const terms: Commuting = {
  commuteMethod: "vehicle",
  commuteKm: 2,
  commuteFare: 0n,
  commuteParking: 0n,
  commuteToll: 0n,
};
it("距離別の境界と改正前後の月額", () => {
  const bands = [
    [2, 4200n],
    [10, 7300n],
    [15, 13500n],
    [25, 19700n],
    [35, 25900n],
    [45, 32300n],
    [55, 38700n],
    [65, 45700n],
    [75, 52700n],
    [85, 59600n],
    [95, 66400n],
  ] as const;
  let previous = 0n;
  for (const [km, limit] of bands) {
    expect(splitCommute(100000n, "2026-04-01", { ...terms, commuteKm: km - 0.001 }).limit).toBe(
      previous,
    );
    expect(splitCommute(100000n, "2026-04-01", { ...terms, commuteKm: km }).limit).toBe(limit);
    expect(splitCommute(100000n, "2026-03-31", { ...terms, commuteKm: km }).limit).toBe(
      km >= 55 ? 38700n : limit,
    );
    previous = limit;
  }
  expect(splitCommute(200000n, "2025-03-31", terms)).toMatchObject({
    taxable: 0n,
    nonTaxable: 200000n,
  });
  expect(splitCommute(200000n, "2025-04-01", terms).taxable).toBe(195800n);
});
it("駐車場の条件、運賃と有料道路の併用、上限", () => {
  const vehicle = { ...terms, commuteParking: 8000n };
  expect(splitCommute(20000n, "2026-03-31", vehicle).limit).toBe(4200n);
  expect(splitCommute(20000n, "2026-04-01", vehicle).limit).toBe(9200n);
  expect(splitCommute(20000n, "2026-04-01", { ...vehicle, commuteParking: 3200n }).limit).toBe(
    7400n,
  );
  expect(splitCommute(20000n, "2026-04-01", { ...vehicle, commuteKm: 1.99 }).taxable).toBe(20000n);
  const both = {
    ...vehicle,
    commuteMethod: "both",
    commuteFare: 120000n,
    commuteToll: 30000n,
  } as const;
  expect(splitCommute(160000n, "2026-04-01", both)).toMatchObject({
    limit: 150000n,
    taxable: 10000n,
    nonTaxable: 150000n,
  });
  expect(splitCommute(160000n, "2026-04-01", { ...both, commuteMethod: "transit" }).limit).toBe(
    120000n,
  );
  expect(splitCommute(10000n, "2026-04-01", both).taxable).toBe(0n);
  for (const amount of [150000n, 150001n])
    expect(splitCommute(amount, "2026-04-01", { ...terms, commuteMethod: "unset" })).toMatchObject({
      taxable: 0n,
      nonTaxable: amount,
      warning: amount > 150000n,
    });
});
it("日額は月の合計を使い、再度日割りしない", () => {
  const pay = payrollBreakdown(
    120000n,
    dailyCommute(500n, 9.5),
    [],
    { mode: "calendar", days: 15, total: 30 },
    {
      payType: "daily",
      unitPay: 12000n,
      dailyWorkMinutes: 480,
      commuteDaily: true,
      targetDays: 9.5,
      targetMinutes: null,
      comparable: 240000n,
      comparableCommute: 10000n,
    },
    { paymentDate: "2026-04-01", terms },
  );
  expect(pay).toMatchObject({
    commutePay: 5000n,
    taxableCommute: 800n,
    nonTaxablePay: 4200n,
    employmentWages: 125000n,
    socialRemuneration: 125000n,
  });
});
