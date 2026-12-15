import { describe, expect, it } from "vitest";
import {
  officerBonusDeadline,
  officerPayPeriods,
  regularPayRevisionDeadline,
  reviewOfficerRevision,
} from "../src";

describe("役員報酬の改定と届出", () => {
  it("uses the resolution date, not the effective payroll month, for the three-month boundary", () => {
    expect(regularPayRevisionDeadline("2026-04-01")).toBe("2026-06-30");
    const entry = {
      decisionOn: "2026-06-30",
      firstPayMonth: "2026-07",
      amount: 500_000n,
      reason: "regular",
    } as const;
    expect(reviewOfficerRevision(entry, "2026-04-01", 400_000n).warning).toBeNull();
    expect(
      reviewOfficerRevision({ ...entry, decisionOn: "2026-07-01" }, "2026-04-01", 400_000n),
    ).toMatchObject({
      warning: "late",
      difference: 100_000n,
    });
    expect(
      reviewOfficerRevision(
        { ...entry, decisionOn: "2026-07-01", reason: "extraordinary" },
        "2026-04-01",
        400_000n,
      ).warning,
    ).toBeNull();
    expect(
      reviewOfficerRevision(
        { ...entry, decisionOn: "2026-07-01", reason: "deterioration" },
        "2026-04-01",
        600_000n,
      ).warning,
    ).toBeNull();
    expect(
      reviewOfficerRevision({ ...entry, reason: "deterioration" }, "2026-04-01", 400_000n).warning,
    ).toBe("deterioration_requires_reduction");
    expect(
      reviewOfficerRevision({ ...entry, reason: "appointment" }, "2026-04-01", null).warning,
    ).toBeNull();
  });

  it("uses the earlier event, the four-month cap, and the later extraordinary deadline when confirmed", () => {
    const common = { fiscalStart: "2026-04-01", dutiesFrom: "2026-06-15" } as const;
    expect(officerBonusDeadline({ ...common, resolutionOn: "2026-06-01" }).dueDate).toBe(
      "2026-07-01",
    );
    expect(officerBonusDeadline({ ...common, resolutionOn: "2026-06-15" }).dueDate).toBe(
      "2026-07-15",
    );
    expect(officerBonusDeadline({ ...common, resolutionOn: "2026-06-20" }).dueDate).toBe(
      "2026-07-15",
    );
    expect(
      officerBonusDeadline({ ...common, dutiesFrom: "2026-11-15", resolutionOn: "2026-11-13" }),
    ).toEqual({
      regular: "2026-07-31",
      extraordinary: "2026-12-15",
      dueDate: "2026-07-31",
    });
    expect(
      officerBonusDeadline({
        ...common,
        dutiesFrom: "2026-11-15",
        resolutionOn: "2026-11-13",
        extraordinaryOn: "2026-11-15",
      }).dueDate,
    ).toBe("2026-12-15");
    expect(
      officerBonusDeadline({
        fiscalStart: "2026-04-15",
        foundedOn: "2026-04-15",
        dutiesFrom: "2026-04-15",
        resolutionOn: null,
      }).dueDate,
    ).toBe("2026-06-15");
  });

  it("groups equal paid amounts into contiguous periods", () => {
    expect(
      officerPayPeriods([
        { month: "2026-11", amount: 400_000n },
        { month: "2026-12", amount: 400_000n },
        { month: "2027-02", amount: 400_000n },
        { month: "2027-03", amount: 450_000n },
      ]),
    ).toEqual([
      { from: "2026-11", through: "2026-12", amount: 400_000n },
      { from: "2027-02", through: "2027-02", amount: 400_000n },
      { from: "2027-03", through: "2027-03", amount: 450_000n },
    ]);
  });
});
