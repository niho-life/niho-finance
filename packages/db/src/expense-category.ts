import { findTemplateAccount } from "@niho-finance/ledger";
import type { ExpenseCategory } from "@niho-finance/reader";
import type { Db } from "./audit";

/** The reading's 費用の分類 → the standard account code (20-reader §10.5). */
export const EXPENSE_CATEGORY_ACCOUNT_CODES: Readonly<Record<ExpenseCategory, string>> = {
  transport: "5360",
  meeting: "5370",
  entertainment: "5380",
  supplies: "5330",
  books: "5420",
  communication: "5320",
  software: "5325",
  utilities: "5310",
  rent: "5300",
  repair: "5340",
  advertising: "5350",
  fee: "5400",
  membership: "5430",
  purchase: "5000",
  outsourcing: "5100",
  vehicle: "5345",
  shipping: "5120",
  lease: "5305",
  training: "5425",
};

/** 後から足した分類。番号を独自の科目に使っている会社があるため、名称と区分も照合する。 */
const NAMED_CATEGORIES: readonly ExpenseCategory[] = [
  "purchase",
  "outsourcing",
  "vehicle",
  "shipping",
  "lease",
  "training",
];

/** Category → account id, for the categories whose account exists and is active. */
export async function loadExpenseCategoryAccounts(db: Db): Promise<Map<ExpenseCategory, string>> {
  const accounts = await db.account.findMany({
    where: {
      code: { in: Object.values(EXPENSE_CATEGORY_ACCOUNT_CODES) },
      kind: "expense",
      isActive: true,
    },
    select: { id: true, code: true, name: true, group: true, standardChart: true },
  });
  const byCode = new Map(accounts.map((account) => [account.code, account]));
  return new Map(
    (Object.entries(EXPENSE_CATEGORY_ACCOUNT_CODES) as [ExpenseCategory, string][]).flatMap(
      ([category, code]) => {
        const account = byCode.get(code);
        if (!account) return [];
        if (NAMED_CATEGORIES.includes(category) && !account.standardChart) {
          const template = findTemplateAccount(code);
          if (template?.name !== account.name || template.group !== account.group) return [];
        }
        return [[category, account.id] as const];
      },
    ),
  );
}
