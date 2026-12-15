import { describe, expect, it } from "vitest";
import { matchActionEvidence } from "../src/action-center";

const line = { id: "a", date: "2026-12-10", amount: -3_300n, partner: "架空 Ａ商店" } as const;
const receipt = {
  id: "receipt",
  date: "2026-12-13",
  amount: 3_300n,
  partner: " 架空  A商店 ",
  title: "領収書.pdf",
} as const;

describe("要対応の明細と証憑の組み合わせ", () => {
  it("pairs equal integer yen across the inclusive 3-day window and ranks reference candidates", () => {
    const { pairs, candidates } = matchActionEvidence(
      [line],
      [
        { ...receipt, id: "reference", date: "2026-12-06" },
        { ...receipt, id: "other-amount", amount: 3_301n },
        { ...receipt, id: "outside-window", date: "2026-12-18" },
        receipt,
      ],
    );
    expect(pairs.get("a")).toMatchObject({ id: "receipt", days: 3, samePartner: true });
    expect(candidates.get("a")?.map((item) => item.id)).toEqual(["receipt", "reference"]);
  });

  it("leaves overlapping rows separate, even when only one candidate has the same partner", () => {
    expect(
      matchActionEvidence(
        [line],
        [{ ...receipt, id: "different", date: "2026-12-10", partner: "別の店" }, receipt],
      )
        .candidates.get("a")
        ?.map((item) => item.id),
    ).toEqual(["receipt", "different"]);
    expect(
      matchActionEvidence(
        [line],
        [{ ...receipt, id: "different", date: "2026-12-10", partner: "別の店" }, receipt],
      ).pairs.size,
    ).toBe(0);
    expect(
      matchActionEvidence([line, { ...line, id: "b", date: "2026-12-14" }], [receipt]).pairs.size,
    ).toBe(0);
  });
});
