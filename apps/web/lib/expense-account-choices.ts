/** These accounts are normally posted by payroll or year-end procedures. */
const PROCEDURE_ACCOUNT_CODES = new Set(["5200", "5210", "5220", "5460", "5470", "5480", "8000"]);

export function expenseAccountGroup(account: { kind: string; code: string }) {
  if (account.kind !== "expense") return "other";
  return PROCEDURE_ACCOUNT_CODES.has(account.code) ? "procedure" : "expense";
}

/** Preserve evidence and manually entered descriptions. */
export function defaultExpenseDescription(
  description: string,
  partnerName: string | undefined,
  accountName: string | undefined,
) {
  return description.trim() || !partnerName || !accountName
    ? description
    : `${partnerName} ${accountName}`.slice(0, 200);
}
