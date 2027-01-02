import { payrollVisibility } from "@/lib/authz";
import {
  entriesFilterSchema,
  listJournalEntries,
  loadCurrentFiscalYear,
  loadEntryFormOptions,
  todayInJapan,
  type JournalEntryTotals,
} from "@niho-finance/db";
import type { CalendarDate } from "@niho-finance/ledger";
import { periodPresets } from "@/lib/period-presets";
import type { Metadata } from "next";
import { BOOKS } from "@/features/books-nav";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { currentUser } from "@/lib/authz";
import { formatAmountDisplay } from "@/lib/format";
import { db } from "@/lib/data";
import { EntriesFilter } from "./_components/entries-filter";
import { EntriesTable } from "./_components/entries-table";
import { entriesQuery } from "./_components/list-query";

export const metadata: Metadata = { title: BOOKS.label };

function Totals({ count, totals }: { count: number; totals: JournalEntryTotals }) {
  const amounts =
    "revenue" in totals
      ? ([
          ["収益", totals.revenue],
          ["費用", totals.expense],
        ] as const)
      : ([
          ["借方", totals.debit],
          ["貸方", totals.credit],
        ] as const);
  return (
    <dl className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-sm tabular-nums">
      <div>
        <dt className="sr-only">件数</dt>
        <dd>{count.toLocaleString("ja-JP")} 件</dd>
      </div>
      {[...amounts, ["差引", totals.difference] as const].map(([label, amount]) => (
        <div key={label} className="flex gap-1">
          <dt>{label}</dt>
          <dd className={amount < 0n ? "text-muted" : ""}>{formatAmountDisplay(amount)} 円</dd>
        </div>
      ))}
    </dl>
  );
}

/** 取引 (11 §3): the journal of the period, narrowed by the URL's parameters, 50 per page. */
export default async function EntriesPage({ searchParams }: PageProps<"/entries">) {
  const filters = entriesFilterSchema.parse(await searchParams);
  const prisma = await db();
  const today = todayInJapan();
  const fiscalYear = await loadCurrentFiscalYear(prisma, today);
  const presets = periodPresets(today, fiscalYear);
  const thisYear = presets.this_year;
  // Without dates the list shows 今期 (the fiscal year of today).
  const noDates = filters.from === null && filters.to === null;
  const period: { from: CalendarDate | null; to: CalendarDate | null } = noDates
    ? { from: thisYear?.from ?? null, to: thisYear?.to ?? null }
    : { from: filters.from, to: filters.to };
  const query = { ...filters, ...period };
  const result = await listJournalEntries(prisma, query, filters.page, {
    ...(await payrollVisibility()),
    includeTotals: true,
  });
  const options = await loadEntryFormOptions(prisma, {
    includeIds: [
      ...[filters.account, filters.partner, filters.segment, filters.tag].flatMap((id) =>
        id ? [id] : [],
      ),
      ...result.rows.flatMap((row) => row.accountIds),
    ],
  });
  // Anything but the default view (今期, 登録済み) counts as narrowed, dates included: an empty
  // narrowed list says 「条件に合う取引がありません」, not that there are no entries at all.
  const narrowed = Boolean(
    !noDates ||
    filters.account ||
    filters.partner ||
    filters.segment ||
    filters.tag ||
    filters.minimum !== null ||
    filters.maximum !== null ||
    filters.evidence ||
    filters.q ||
    filters.status !== "posted",
  );
  const comments = result.rows.length
    ? await prisma.comment.groupBy({
        by: ["targetId"],
        where: { target: "entry", targetId: { in: result.rows.map(({ id }) => id) } },
        _count: { _all: true },
      })
    : [];
  const commentCounts = Object.fromEntries(comments.map((row) => [row.targetId, row._count._all]));
  const listQuery = entriesQuery({ ...query, page: result.page });
  const user = await currentUser();
  const role = user.state === "unregistered" ? null : user.role;
  const bulkOptions =
    role === "owner" || role === "accountant"
      ? {
          account: options.accounts.map(({ id, code, name, isActive }) => ({
            id,
            label: `${code} ${name}`,
            isActive,
          })),
          segment: (options.showSegments ? options.segments : []).map(({ id, name, isActive }) => ({
            id,
            label: name,
            isActive,
          })),
          partner: options.partners.map(({ id, name, isActive }) => ({
            id,
            label: name,
            isActive,
          })),
          tax: options.taxCategories.map(({ code, name, isActive, direction }) => ({
            id: code,
            label: name,
            isActive,
            direction,
          })),
          tag: options.memoTags.map(({ id, name, isActive }) => ({ id, label: name, isActive })),
        }
      : null;

  return (
    <>
      <PageHeader
        title={BOOKS.label}
        meta={fiscalYear ? `第 ${fiscalYear.no} 期` : undefined}
        actions={
          bulkOptions && result.rows.length ? (
            <ButtonLink
              href={`/books/transactions/export${listQuery ? `?${listQuery}` : ""}`}
              aria-label="表示中の取引を CSV で書き出す"
              size="sm"
              download
            >
              書き出す
            </ButtonLink>
          ) : null
        }
      />
      <SectionTabs section="books" current="transactions" />

      <EntriesFilter
        key={listQuery}
        values={{
          from: period.from ?? "",
          to: period.to ?? "",
          account: filters.account ?? "",
          partner: filters.partner ?? "",
          segment: filters.segment ?? "",
          tag: filters.tag ?? "",
          minimum: filters.minimum?.toString() ?? "",
          maximum: filters.maximum?.toString() ?? "",
          evidence: filters.evidence ?? "",
          status: filters.status,
          q: filters.q ?? "",
        }}
        presets={presets}
        accounts={options.accounts.map((account) => ({
          value: account.id,
          label: `${account.code} ${account.name}`,
        }))}
        partners={options.partners.map((partner) => ({ value: partner.id, label: partner.name }))}
        segments={
          options.showSegments
            ? options.segments.map((segment) => ({ value: segment.id, label: segment.name }))
            : []
        }
        tags={options.memoTags.map((tag) => ({ value: tag.id, label: tag.name }))}
        filtered={narrowed}
      />
      {result.total === 0 ? (
        narrowed ? (
          <EmptyState
            title="条件に合う取引がありません"
            action={
              <ButtonLink href={BOOKS.href} size="sm">
                絞り込みを外す
              </ButtonLink>
            }
          />
        ) : (
          <EmptyState title="取引がありません" />
        )
      ) : (
        <>
          {result.totals ? <Totals count={result.total} totals={result.totals} /> : null}
          <EntriesTable
            showSegments={options.showSegments}
            key={listQuery}
            rows={result.rows}
            listQuery={listQuery}
            bulkOptions={bulkOptions}
            commentCounts={commentCounts}
          />
          <Pagination
            page={result.page}
            pageCount={result.pageCount}
            total={result.total}
            href={(page) => {
              const search = entriesQuery({ ...query, page });
              return search ? `${BOOKS.href}?${search}` : BOOKS.href;
            }}
          />
        </>
      )}
    </>
  );
}
