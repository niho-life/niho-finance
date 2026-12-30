import { describe, expect, it } from "vitest";
import { suggestAllocations } from "@/app/(app)/invoices/_components/suggest-allocations";

const row = (id: string, balance: string, matchesPartner = true) => ({
  id,
  balance,
  matchesPartner,
  partnerId: "partner",
});

describe("deposit allocation suggestions", () => {
  it("prefills only an exact amount for a matching partner", () => {
    expect(suggestAllocations([row("a", "1000"), row("b", "1000", false)], 1000n)).toEqual(["a"]);
    expect(suggestAllocations([row("a", "1440")], 1000n)).toEqual([]);
  });

  it("suggests an unambiguous exact pair and leaves ambiguous allocations blank", () => {
    const rows = [row("a", "600"), row("b", "400")];
    expect(suggestAllocations([rows[0]!, { ...rows[1]!, partnerId: "another" }], 1000n)).toEqual(
      [],
    );
    expect(
      suggestAllocations([row("a", "1000"), { ...row("b", "600"), partnerId: "other" }], 1000n),
    ).toEqual([]);
    expect(suggestAllocations(rows, 1000n)).toEqual(["a", "b"]);
    expect(suggestAllocations([...rows, row("c", "400")], 1000n)).toEqual([]);
    expect(suggestAllocations([row("a", "1000"), row("b", "1000")], 1000n)).toEqual([]);
    expect(suggestAllocations([row("a", "1000"), row("b", "800")], 1000n, "b")).toEqual([]);
  });

  it("prefills the receivable the person opened even when the payer name is unknown", () => {
    const rows = [row("a", "1000", false), row("b", "1000", false), row("c", "800", false)];
    expect(suggestAllocations(rows, 1000n)).toEqual([]);
    expect(suggestAllocations(rows, 1000n, "b")).toEqual(["b"]);
    expect(suggestAllocations(rows, 1000n, "c")).toEqual([]);
  });
});
