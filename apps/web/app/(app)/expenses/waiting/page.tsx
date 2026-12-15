import { listExpenseWaits, loadExpenseWaitCandidates } from "@niho-finance/db";
import type { Metadata } from "next";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { WaitingExpenseQueue } from "./waiting-expense-queue";

export const metadata: Metadata = { title: "待機中の経費" };

export default async function WaitingExpensesPage({
  searchParams,
}: PageProps<"/expenses/waiting">) {
  const params = await searchParams;
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const prisma = await db();
  const selected =
    rawId && rawId.length <= 64 ? await loadExpenseWaitCandidates(prisma, rawId) : null;
  const rows = rawId ? (selected ? [selected] : []) : await listExpenseWaits(prisma);
  return (
    <>
      <SectionTabs section="actions" current="waiting" />
      <PageHeader title="待機中" meta={`${rows.length.toLocaleString("ja-JP")} 件`} />
      {rawId ? (
        <div className="mb-4">
          <ButtonLink href="/expenses/waiting" size="sm" variant="secondary">
            待機中の一覧を開く
          </ButtonLink>
        </div>
      ) : null}
      {rows.length ? (
        <WaitingExpenseQueue key={rawId ?? "all"} rows={rows} />
      ) : (
        <EmptyState
          title={rawId ? "対象の経費は待機中ではありません" : "明細待ちの経費はありません"}
          description={
            rawId
              ? "待機中の一覧で現在の状態を確認してください"
              : "口座・カードの明細が届く前に登録した経費は、ここで照合できます"
          }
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
