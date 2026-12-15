import { describe, expect, it } from "vitest";
import { defaultExpenseDescription, expenseAccountGroup } from "@/lib/expense-account-choices";

describe("expense input choices", () => {
  it("folds payroll and year-end accounts with non-expense accounts", () => {
    expect(expenseAccountGroup({ kind: "expense", code: "5330" })).toBe("expense");
    for (const code of ["5200", "5210", "5220", "5460", "5470", "5480", "8000"]) {
      expect(expenseAccountGroup({ kind: "expense", code })).toBe("procedure");
    }
    expect(expenseAccountGroup({ kind: "asset", code: "1500" })).toBe("other");
  });

  it("fills an empty description only when both names are available", () => {
    expect(defaultExpenseDescription("", "サンプル商店", "消耗品費")).toBe("サンプル商店 消耗品費");
    expect(defaultExpenseDescription("領収書の内容", "サンプル商店", "消耗品費")).toBe(
      "領収書の内容",
    );
    expect(defaultExpenseDescription("", undefined, "消耗品費")).toBe("");
  });
});
