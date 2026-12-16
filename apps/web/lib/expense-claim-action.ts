export interface ExpenseClaimAction {
  href: string;
  label: string;
}

export function selfExpenseClaimAction(input: {
  employeeKind: string | null | undefined;
  role: string;
  ownerWalletId: string | null;
}): ExpenseClaimAction | null {
  if (input.employeeKind !== "officer") {
    return { href: "/me/expenses?new=1", label: "立替精算を申請" };
  }
  if (
    (input.role === "owner" || input.role === "accountant") &&
    input.ownerWalletId
  ) {
    return {
      href: `/record?type=expense&counterpart=wallet:${encodeURIComponent(input.ownerWalletId)}`,
      label: "役員立替を記録",
    };
  }
  return null;
}

export function showProxyExpenseClaim(employeeKind: string | null | undefined): boolean {
  return employeeKind !== "officer";
}
