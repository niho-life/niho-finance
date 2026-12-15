import { isReservedAccount, walletAccountIdsOf } from "@niho-finance/ledger";
import { listExpenseItems } from "@niho-finance/db";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { ExpenseItemList } from "./expense-item-list";

export const metadata = { title: "経費の種類" };

export default async function ExpenseItemsPage() {
  const prisma = await db();
  const [items, accounts, taxes, wallets] = await Promise.all([
    listExpenseItems(prisma),
    prisma.account.findMany({
      where: { kind: { in: ["expense", "asset", "liability"] } },
      orderBy: { code: "asc" },
    }),
    prisma.taxCategory.findMany({
      where: { direction: { not: "sales" } },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.wallet.findMany({
      where: { isActive: true },
      select: { accountId: true, isActive: true },
    }),
  ]);
  const walletAccounts = walletAccountIdsOf(wallets);
  return (
    <>
      <PageHeader title="経費の種類" back={{ href: "/settings", label: "設定" }} />
      <ExpenseItemList
        items={items.map(({ account, taxCategory, ...item }) => ({
          ...item,
          accountName: account.name,
          taxName: taxCategory.name,
        }))}
        accounts={accounts
          .filter((x) => !isReservedAccount(x, walletAccounts))
          .map(({ id, name, isActive }) => ({ id, name, isActive }))}
        taxes={taxes.map(({ code, name, isActive }) => ({ id: code, name, isActive }))}
      />
    </>
  );
}
