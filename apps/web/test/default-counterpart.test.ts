import { describe, expect, it } from "vitest";
import { defaultSimpleEntryCounterpart } from "../app/(app)/entries/_components/default-counterpart";

describe("defaultSimpleEntryCounterpart", () => {
  it("leaves the field blank when there are no wallets", () => {
    expect(defaultSimpleEntryCounterpart([])).toBe("");
  });

  it("uses the only active wallet", () => {
    expect(defaultSimpleEntryCounterpart([{ id: "cash", isActive: true }])).toBe("wallet:cash");
  });

  it("uses the first active wallet and skips inactive wallets", () => {
    expect(
      defaultSimpleEntryCounterpart([
        { id: "inactive", isActive: false },
        { id: "bank", isActive: true },
        { id: "card", isActive: true },
      ]),
    ).toBe("wallet:bank");
  });

  it("keeps an explicit initial counterpart", () => {
    expect(defaultSimpleEntryCounterpart([], "account:payable")).toBe("account:payable");
  });
});
