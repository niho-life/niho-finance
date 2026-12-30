import { describe, expect, it } from "vitest";
import { transferGroups } from "../src/transfer-batches";

describe("transfer grouping", () => {
  it("requires the same account and holder and keeps payroll and claims separate", () => {
    const recipient = {
      bankCode: "9999",
      branchCode: "998",
      accountNumber: "0000042",
      accountType: "ordinary" as const,
      holderKana: "ｶｸｳ",
    };
    const row = {
      ref: "payable:a",
      recipient,
      label: "架空",
      dueOn: "2026-12-20" as const,
      amount: 1000n,
      problem: null,
      settingsHref: "",
    };
    const rows = [
      row,
      { ...row, ref: "payable:b", dueOn: "2026-12-30" as const },
      { ...row, ref: "payable:c", recipient: { ...recipient, holderKana: "ﾍﾞﾂ" } },
      { ...row, ref: "payable:d", recipient: { ...recipient, branchCode: "997" } },
      { ...row, ref: "claim:e", claimantId: "x" },
      { ...row, ref: "claim:f", claimantId: "x" },
    ];
    expect(transferGroups(rows, "general", true).map((group) => group.length)).toEqual([
      2, 1, 1, 2,
    ]);
    expect(transferGroups(rows, "general", false).map((group) => group.length)).toEqual([
      1, 1, 1, 1, 2,
    ]);
    expect(transferGroups(rows.slice(0, 2), "payroll", true)).toHaveLength(2);
  });
});
