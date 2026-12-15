import {
  countDocumentFacets,
  documentSearchSchema,
  listDocumentRetentionYears,
  listPartners,
  loadReadingStates,
  searchDocuments,
} from "@niho-finance/db";
import { DOCUMENT_GALLERY_STATUS_LABELS, formatYenInput } from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { buttonClass, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { appEnv } from "@/lib/env";
import { ArchiveSelection } from "./_components/archive-selection";
import { DocumentsGallery } from "./_components/documents-gallery";
import { DocumentsSearch } from "./_components/documents-search";
import { DocumentsTable } from "./_components/documents-table";
import { EmailForwarding } from "./_components/email-evidence";
import { documentsHref, documentsQuery, hasConditions } from "./_components/list-query";
import { Pager } from "./_components/pager";
import { Uploader } from "./_components/uploader";

export const metadata: Metadata = { title: "証憑" };

function chipClass(active: boolean): string {
  return `inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold ${
    active
      ? "border-text text-text"
      : "border-border text-muted hover:border-border-2 hover:text-text"
  }`;
}

export default async function DocumentsPage({ searchParams }: PageProps<"/documents">) {
  const params = await searchParams;
  const raw = Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]),
  );
  const view = raw.view === "gallery" ? "gallery" : "table";
  // Old links with state=voided open the same facet as the current filter.
  const parsed = documentSearchSchema.safeParse({
    ...raw,
    tab: "all",
    status: raw.status ?? (raw.tab === "voided" ? "voided" : undefined),
  });
  const filters = parsed.success ? parsed.data : documentSearchSchema.parse({ tab: "all" });
  const searchError = parsed.success
    ? null
    : (parsed.error.issues[0]?.message ?? "検索の条件が正しくありません");
  const prisma = await db();
  const now = new Date();
  const [facets, partners, firstResult] = await Promise.all([
    countDocumentFacets(prisma, filters, now),
    listPartners(prisma),
    searchDocuments(prisma, filters, { now }),
  ]);
  const lastPage = Math.max(1, Math.ceil(firstResult.total / firstResult.pageSize));
  const result =
    firstResult.page > lastPage
      ? await searchDocuments(prisma, filters, { page: lastPage, now })
      : firstResult;
  const partnerNames = [
    ...new Set(partners.filter((partner) => partner.isActive).map((partner) => partner.name)),
  ];
  const [readingStates, retentionYears] =
    view === "table" && result.rows.length
      ? await Promise.all([
          loadReadingStates(
            prisma,
            result.rows.map((row) => row.id),
          ),
          listDocumentRetentionYears(prisma),
        ])
      : ([undefined, []] as const);
  const clearHref = documentsHref({ tab: "all" }, view);
  const conditions = { ...filters, page: 1 };
  const narrowed = hasConditions(filters) || !parsed.success;
  const mailAddress = appEnv().NIHO_FINANCE_EVIDENCE_MAIL_ADDRESS;

  return (
    <>
      <SectionTabs section="books" current="evidence" />
      <PageHeader title="証憑" />
      <details className="mb-3">
        <summary className="cursor-pointer text-[13px] font-bold text-muted">証憑を預ける</summary>
        <div className="mt-2">
          <Uploader compact />
          {mailAddress ? <EmailForwarding address={mailAddress} /> : null}
        </div>
      </details>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <nav aria-label="証憑の状態" className="flex max-w-full gap-1.5 overflow-x-auto pb-1">
          <Link
            href={documentsHref({ ...conditions, status: null }, view)}
            aria-current={filters.status === null ? "page" : undefined}
            className={chipClass(filters.status === null)}
          >
            すべて
            <span className="num font-bold text-muted">
              {facets.statuses
                .reduce((sum, status) => sum + status.count, 0)
                .toLocaleString("ja-JP")}
            </span>
          </Link>
          {facets.statuses.map(({ value, count }) => (
            <Link
              key={value}
              href={documentsHref({ ...conditions, status: value }, view)}
              aria-current={value === filters.status ? "page" : undefined}
              className={chipClass(value === filters.status)}
            >
              {DOCUMENT_GALLERY_STATUS_LABELS[value]}
              <span className="num font-bold text-muted">{count.toLocaleString("ja-JP")}</span>
            </Link>
          ))}
        </nav>
        <nav aria-label="表示形式" className="flex gap-1.5">
          <Link
            href={documentsHref(filters, "table")}
            aria-current={view === "table" ? "page" : undefined}
            className={chipClass(view === "table")}
          >
            表
          </Link>
          <Link
            href={documentsHref(filters, "gallery")}
            aria-current={view === "gallery" ? "page" : undefined}
            className={chipClass(view === "gallery")}
          >
            サムネイル
          </Link>
        </nav>
      </div>
      <DocumentsSearch
        key={JSON.stringify(raw)}
        values={{
          tab: "all",
          status: filters.status ?? "",
          view,
          from: raw.from ?? "",
          to: raw.to ?? "",
          partner: raw.partner ?? "",
          kind: raw.kind ?? "",
          q: raw.q ?? "",
          amountMin: parsed.success ? formatYenInput(filters.amountMin) : (raw.amountMin ?? ""),
          amountMax: parsed.success ? formatYenInput(filters.amountMax) : (raw.amountMax ?? ""),
        }}
        partnerNames={partnerNames}
        kinds={facets.kinds}
        narrowed={narrowed}
        clearHref={clearHref}
        error={searchError}
      />
      {result.total === 0 ? (
        narrowed ? (
          <EmptyState
            title="条件に合う証憑がありません"
            description="条件を変えるか、消してください"
            action={
              <ButtonLink href={clearHref} size="sm">
                条件を消す
              </ButtonLink>
            }
          />
        ) : (
          <EmptyState
            title="証憑がありません"
            description="領収書や請求書を選ぶか、スマホで撮影します"
          />
        )
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <p className="num text-[13px] text-muted">{result.total.toLocaleString("ja-JP")} 件</p>
            <a
              href={`/api/documents/index.csv?${documentsQuery(conditions, { explicitTab: true })}`}
              download
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              索引簿を書き出す
            </a>
          </div>
          <ArchiveSelection
            key={documentsHref(filters, view)}
            filters={documentsQuery(conditions, { explicitTab: true })}
            total={result.total}
            pageCount={result.rows.length}
          >
            {view === "table" ? (
              <DocumentsTable
                rows={result.rows}
                readingStates={readingStates}
                retentionYears={retentionYears}
              />
            ) : (
              <DocumentsGallery rows={result.rows} />
            )}
          </ArchiveSelection>
          <Pager
            page={result.page}
            pageSize={result.pageSize}
            total={result.total}
            href={(page) => documentsHref({ ...filters, page }, view)}
          />
        </>
      )}
    </>
  );
}
