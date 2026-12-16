import { describe, expect, it } from "vitest";
import { selfExpenseClaimAction, showProxyExpenseClaim } from "../lib/expense-claim-action";

describe("立替精算の入口", () => {
  it("役員に結び付いた管理者・経理は役員立替の記録を開く", () => {
    expect(
      selfExpenseClaimAction({
        employeeKind: "officer",
        role: "owner",
        ownerWalletId: "wallet-owner",
      }),
    ).toEqual({
      href: "/record?type=expense&counterpart=wallet:wallet-owner",
      label: "役員立替を記録",
    });
    expect(
      selfExpenseClaimAction({
        employeeKind: "officer",
        role: "accountant",
        ownerWalletId: "wallet-owner",
      })?.label,
    ).toBe("役員立替を記録");
  });

  it("役員以外は立替精算を申請でき、役員には代理申請を表示しない", () => {
    expect(
      selfExpenseClaimAction({ employeeKind: "employee", role: "employee", ownerWalletId: null }),
    ).toEqual({ href: "/me/expenses?new=1", label: "立替精算を申請" });
    expect(showProxyExpenseClaim("officer")).toBe(false);
    expect(showProxyExpenseClaim("employee")).toBe(true);
  });

  it("役員立替の記録先がない場合と記録権限のない場合は入口を表示しない", () => {
    expect(
      selfExpenseClaimAction({ employeeKind: "officer", role: "employee", ownerWalletId: null }),
    ).toBeNull();
    expect(
      selfExpenseClaimAction({ employeeKind: "officer", role: "owner", ownerWalletId: null }),
    ).toBeNull();
  });
});
