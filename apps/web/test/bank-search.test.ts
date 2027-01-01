import { describe, expect, it } from "vitest";
import { findBanks } from "../lib/bank-search";

describe("bank search", () => {
  it.each(["みずほ銀行", "みずほ", "ミズホ", "0001"])("finds Mizuho by %s", (term) => {
    expect(findBanks(term)[0]?.code).toBe("0001");
  });
  it("accepts a full institution or branch name", () => {
    expect(findBanks("東京信用金庫")[0]?.name).toBe("東京信金");
    expect(findBanks("銀座支店", "0001")[0]?.name).toBe("銀座");
  });
});
