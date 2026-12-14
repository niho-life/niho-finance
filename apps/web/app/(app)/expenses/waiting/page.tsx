import { listExpenseWaits } from "@niho-finance/db";
import type { Metadata } from "next";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { WaitingExpenseQueue } from "./waiting-expense-queue";

export const metadata: Metadata = { title: "待機中の経費" };

export default async function WaitingExpensesPage() {
  const rows = await listExpenseWaits(await db());
  return (
    <>
      <SectionTabs section="actions" current="waiting" />
      <PageHeader title="待機中" meta={`${rows.length.toLocaleString("ja-JP")} 件`} />
      {rows.length ? (
        <WaitingExpenseQueue rows={rows} />
      ) : (
        <EmptyState
          title="明細待ちの経費はありません"
          description="口座・カードの明細が届く前に登録した経費は、ここで照合できます"
          action={
            <ButtonLink href="/record?type=expense" size="sm">
              経費を記録
            </ButtonLink>
          }
        />
      )}
    </>
  );
}
