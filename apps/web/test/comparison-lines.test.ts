import { describe, expect, it } from "vitest";
import { alignComparisonLines } from "../app/(app)/reports/_lib/comparison-lines";
import type { TrialBalanceLine } from "../app/(app)/reports/_lib/trial-balance-view";

const account: TrialBalanceLine = {
  kind: "account",
  key: "pl:account",
  label: "架空費用",
  level: 2,
  code: "5000",
  accountId: "account",
  subAccountId: null,
  groupLabel: null,
  parentLabel: null,
  opening: 0n,
  debit: 100n,
  credit: 0n,
  period: 100n,
  balance: 100n,
};
const sub: TrialBalanceLine = {
  ...account,
  kind: "subAccount",
  key: "pl:account:sub",
  subAccountId: "sub",
  level: 3,
};

describe("comparison sub-account rows", () => {
  it("preserves the amount without a sub-account when the other period has detail", () => {
    expect(alignComparisonLines([account], [account, sub])).toEqual([
      account,
      {
        ...account,
        kind: "subAccount",
        key: "pl:account:none",
        label: "（補助科目なし）",
        level: 3,
      },
    ]);
  });

  it("leaves existing detail unchanged", () => {
    expect(alignComparisonLines([account, sub], [account])).toEqual([account, sub]);
    expect(alignComparisonLines([account], [account])).toEqual([account]);
  });
});
