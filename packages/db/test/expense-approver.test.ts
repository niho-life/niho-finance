import { describe, expect, it } from "vitest";
import { chooseExpenseApprover } from "../src/expense-approver";

const fallback = { id: "owner", role: "owner", isActive: true } as const;
const manager = { id: "manager", role: "employee", isActive: true } as const;

describe("one-step approval", () => {
  it("uses a live manager or the fallback when there is no manager", () => {
    expect(chooseExpenseApprover("staff", manager, fallback)).toBe("manager");
    expect(chooseExpenseApprover("staff", null, fallback)).toBe("owner");
    expect(chooseExpenseApprover("staff", { ...manager, isActive: false }, fallback)).toBe("owner");
  });
  it("avoids self-approval and requires another owner for the fallback's own claims", () => {
    expect(chooseExpenseApprover(manager.id, manager, fallback)).toBe("owner");
    expect(chooseExpenseApprover(fallback.id, null, fallback)).toBeNull();
    expect(chooseExpenseApprover(fallback.id, { ...manager, role: "owner" }, fallback)).toBe(
      "manager",
    );
    expect(chooseExpenseApprover(fallback.id, manager, fallback)).toBeNull();
  });
});
