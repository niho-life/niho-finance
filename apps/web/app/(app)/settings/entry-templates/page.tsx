import { listEntryTemplates } from "@niho-finance/db";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { TemplateRow } from "./template-row";

export const metadata = { title: "取引テンプレート" };

export default async function EntryTemplatesPage() {
  const prisma = await db();
  const [rows, accounts] = await Promise.all([
    listEntryTemplates(prisma),
    prisma.account.findMany({ select: { id: true, name: true, isActive: true } }),
  ]);
  const names = new Map(
    accounts.filter((item) => item.isActive).map((item) => [item.id, item.name]),
  );
  return (
    <>
      <PageHeader title="取引テンプレート" back={{ href: "/settings", label: "設定" }} />
      {rows.length === 0 && <EmptyState title="取引テンプレートがありません" />}
      <ul className="divide-y divide-border">
        {rows.map((row) => (
          <TemplateRow
            key={row.id}
            id={row.id}
            name={row.name}
            updatedAt={row.updatedAt.toISOString()}
            summary={
              row.body?.lines
                .map(
                  (line) =>
                    `${line.side === "debit" ? "借方" : "貸方"} ${names.get(line.accountId) ?? "科目を選択"}`,
                )
                .join(" · ") ?? "読めません"
            }
          />
        ))}
      </ul>
    </>
  );
}
