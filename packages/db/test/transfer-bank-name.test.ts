import { describe, expect, it } from "vitest";
import { matchesTransferBankName } from "../src/transfer-batches";

describe("transfer bank names", () => {
  it("matches a formal bank name without confusing other financial institutions", () => {
    const bank = { name: "架空", kana: "カクウ", hira: "かくう" };
    expect(matchesTransferBankName("架空銀行", bank)).toBe(true);
    expect(matchesTransferBankName(" カクウ ", bank)).toBe(true);
    expect(matchesTransferBankName("架空信用金庫", bank)).toBe(false);
    expect(
      matchesTransferBankName("架空信金銀行", {
        name: "架空信金",
        kana: "カクウシンキン",
        hira: "かくうしんきん",
      }),
    ).toBe(false);
  });
});
