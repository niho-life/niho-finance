import { documentDeal } from "@/lib/document-deals";
import {
  listWalletTransactions,
  loadEntryFormOptions,
  loadEntryTemplates,
  statementsFilterSchema,
  todayInJapan,
} from "@niho-finance/db";
import { dateParts } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { db } from "@/lib/data";
import { periodPresets } from "@/lib/period-presets";
import { loadCurrentFiscalYear } from "@niho-finance/db";
import { FilterBar } from "./_components/filter-bar";
import { statementsHref, statementsQuery } from "./_components/list-query";
import type { ClientStatementRow } from "./_components/model";
import { StatementsList } from "./_components/statements-list";

export const metadata: Metadata = { title: "明細" };

/**
 * 明細 (15 §3): the imported lines of one state, narrowed by wallet and search, settled in the row
 * (登録・振替・無視) with the mouse or the keyboard. The URL's parameters are the state.
 */
export default async function StatementsPage({ searchParams }: PageProps<"/statements">) {
  const params = await searchParams;
  const filters = statementsFilterSchema.parse(params);
  const prisma = await db();
  const today = todayInJapan();
  const [page, year] = await Promise.all([
    listWalletTransactions(prisma, filters),
    loadCurrentFiscalYear(prisma, today),
  ]);
  // The names of what the chips and results refer to, inactive ones included.
  const referenced = page.rows.flatMap((row) => {
    const suggestion = row.suggestion;
    return [
      suggestion?.accountId,
      suggestion?.taxCategoryCode,
      suggestion?.partnerId,
      suggestion?.segmentId,
      suggestion?.transferToWalletId,
      ...row.candidates.map((candidate) => candidate.walletId),
    ].flatMap((id) => (id ? [id] : []));
  });
  const options = await loadEntryFormOptions(prisma, { includeIds: referenced });
  const narrowed = Boolean(
    filters.wallet ||
    filters.item ||
    filters.q ||
    filters.by ||
    filters.from ||
    filters.to ||
    filters.batch,
  );
  const listQuery = statementsQuery({ ...filters, page: page.page });

  const rows: ClientStatementRow[] = page.rows.map(
    ({ amount, candidates, settledAt: _settledAt, ...row }) => ({
      ...row,
      amount: String(amount),
      candidates: candidates.map((candidate) => ({
        ...candidate,
        amount: String(candidate.amount),
      })),
    }),
  );

  return (
    <>
      <SectionTabs
        section={filters.status === "pending" ? "actions" : "books"}
        current="statements"
      />
      <PageHeader
        title="明細"
        meta={`未処理 ${page.pendingTotal.toLocaleString("ja-JP")} 件`}
        actions={
          // 取込 is S4's screen (CSV per wallet and the Stripe sync, 12-imports).
          <ButtonLink href="/imports" size="sm">
            明細を取り込む
          </ButtonLink>
        }
      />
      <FilterBar
        presets={periodPresets(today, year)}
        filters={filters}
        page={page}
        narrowed={narrowed}
      />
      {filters.item ? (
        <p className="mb-4 text-sm text-muted">
          選択した明細を表示しています。{" "}
          <a className="underline" href={statementsHref({ ...filters, item: null, page: 1 })}>
            選択を解除
          </a>
        </p>
      ) : null}
      <StatementsList
        deal={await documentDeal(prisma, {})}
        key={listQuery}
        recordItem={params.record === "1" ? filters.item : null}
        listQuery={listQuery}
        rows={rows}
        status={filters.status}
        options={{
          entryTemplates: await loadEntryTemplates(prisma, options),
          accounts: options.accounts,
          subAccounts: options.subAccounts,
          taxCategories: options.taxCategories,
          partners: options.partners,
          segments: options.segments,
          showSegments: options.showSegments,
          wallets: options.wallets,
          fiscalYears: options.fiscalYears,
        }}
        thisYear={dateParts(today).year}
        empty={
          narrowed ? (
            <EmptyState
              title="条件に合う明細がありません"
              action={
                <ButtonLink href={statementsHref({ status: filters.status })} size="sm">
                  絞り込みを外す
                </ButtonLink>
              }
            />
          ) : filters.status === "pending" ? (
            <EmptyState
              title="未処理の明細はありません"
              action={
                <ButtonLink href="/imports" size="sm">
                  明細を取り込む
                </ButtonLink>
              }
            />
          ) : (
            <EmptyState
              title="この状態の明細はありません"
              action={
                <ButtonLink href={statementsHref({ wallet: filters.wallet })} size="sm">
                  未処理の明細を開く
                </ButtonLink>
              }
            />
          )
        }
      />
      {page.total > 0 ? (
        <Pagination
          page={page.page}
          pageCount={page.pageCount}
          total={page.total}
          href={(target) => statementsHref({ ...filters, page: target })}
        />
      ) : null}
    </>
  );
}
