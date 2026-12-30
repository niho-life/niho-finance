import { describe, expect, it } from "vitest";
import { filingGrade, payRevisionCandidate, type MonthlyRemuneration } from "../src";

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
