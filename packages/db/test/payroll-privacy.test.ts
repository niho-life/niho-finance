import { describe, expect, it } from "vitest";
import { redactPayrollEntry } from "../src/payroll-privacy";
import { canHandlePayroll } from "../src/users";

const sources = {
  runs: new Map([
    ["monthly", "run"],
    ["bonus", "award"],
  ]),
  payments: new Set(["deadline"]),
  settlements: new Map([["year", "settlement"]]),
  retirements: new Map([["retired", "payment"]]),
};

describe("payroll access", () => {
  it.each([
    ["owner", false, true],
    ["accountant", false, false],
    ["accountant", true, true],
    ["viewer", true, false],
    ["employee", true, false],
  ] as const)("checks %s with payrollAccess %s", (role, payrollAccess, expected) => {
    expect(canHandlePayroll({ role, payrollAccess })).toBe(expected);
    expect(canHandlePayroll({ role, payrollAccess, payrollOnly: true })).toBe(false);
  });
  it.each([
    ["monthly", "run", null],
    ["bonus", "award", null],
    ["tax", "deadline", null],
    ["bad", "run", "給与の仕訳"],
    ["unrecognized", null, "給与の仕訳"],
    ["payout", "payout:line", "給与の支払"],
    ["settlement", "year", "年末調整の精算"],
    ["payment", "retired", "退職手当"],
  ] as const)("handles the original and reversal of %s", (id, sourceId, label) => {
    const entry = { id, sourceId, sourceKind: "payroll", reversalOfId: null, reversalOf: null };
    expect(redactPayrollEntry(entry, sources)).toBe(label);
    expect(
      redactPayrollEntry(
        { ...entry, id: "reverse", reversalOfId: id, reversalOf: { no: 17 } },
        sources,
      ),
    ).toBe(label ? `取消 No.17: ${label}` : null);
    expect(redactPayrollEntry({ ...entry, sourceKind: "manual" }, sources)).toBeNull();
  });
});
