import { parseCalendarDate } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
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
