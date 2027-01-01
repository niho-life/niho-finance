import { loadCompanyFeatures } from "@/lib/data";
import { payrollVisibility } from "@/lib/authz";
import {
  countDocumentFacets,
  evidenceRetention,
  getDocumentDetail,
  documentSearchSchema,
  lastEvidenceMail,
  listDocumentRetentionYears,
  listPartners,
  loadReadingStates,
  searchDocuments,
} from "@niho-finance/db";
import {
  DOCUMENT_GALLERY_STATUS_LABELS,
  DOCUMENT_KIND_LABELS,
  formatYenInput,
} from "@niho-finance/ledger";
import type { Metadata } from "next";
import Link from "next/link";
import { SectionTabs } from "@/components/app-shell/section-tabs";
import { buttonClass, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { db } from "@/lib/data";
import { appEnv } from "@/lib/env";
import { formatDate, formatDateTime, formatYenDisplay } from "@/lib/format";
import { currentUser } from "@/lib/authz";
import { DepositEvidence } from "../actions/deposit-evidence";
import { ArchiveSelection } from "./_components/archive-selection";
import { DocumentPreview } from "./_components/document-preview";
import { DocumentsGallery } from "./_components/documents-gallery";
import { DocumentsSearch } from "./_components/documents-search";
import { DocumentsTable } from "./_components/documents-table";
import { EmailForwarding } from "./_components/email-evidence";
import { EvidencePreviewSheet } from "./_components/evidence-preview-sheet";
import {
  documentTitle,
  documentsHref,
  documentsQuery,
  hasConditions,
} from "./_components/list-query";
import { Pager } from "./_components/pager";

export const metadata: Metadata = { title: "証憑" };

function chipClass(active: boolean): string {
  return `inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold ${
    active
      ? "border-text bg-text text-surface [&_span]:text-surface"
      : "border-border text-muted hover:border-border-2 hover:text-text"
  }`;
}

export default async function DocumentsPage({ searchParams }: PageProps<"/documents">) {
  const { books } = await loadCompanyFeatures();
  const user = books ? null : await currentUser();
  const viewer = user?.state === "registered" && user.role === "viewer";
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
  if (!books && filters.status !== "voided") filters.status = null;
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
  const previewRow = result.rows.find((row) => row.id === raw.preview);
  const mailAddress = appEnv().NIHO_FINANCE_EVIDENCE_MAIL_ADDRESS;
  const [readingStates, retentionYears, detail, lastMail] = await Promise.all([
    view === "table" && result.rows.length
      ? loadReadingStates(
          prisma,
          result.rows.map(({ id }) => id),
        )
      : undefined,
    view === "table" || previewRow ? listDocumentRetentionYears(prisma) : [],
    previewRow ? getDocumentDetail(prisma, previewRow.id, await payrollVisibility()) : null,
    mailAddress ? lastEvidenceMail(prisma) : null,
  ]);
  const clearHref = documentsHref({ tab: "all" }, view);
  const conditions = { ...filters, page: 1 };
  const narrowed = hasConditions(filters) || !parsed.success;
  const currentHref = documentsHref({ ...filters, page: result.page }, view);
  const previewHref = (id: string) => `${currentHref}&preview=${encodeURIComponent(id)}`;
  const retention = detail ? evidenceRetention(detail.txnDate, retentionYears) : null;
  const canRecord =
    detail?.kind === "receipt" &&
    previewRow?.galleryStatus === "unrecorded" &&
    detail.status === "inbox" &&
    detail.links.length === 0;
  return (
    <>
      <PageHeader
        title={books ? "帳簿" : "証憑"}
        actions={
          viewer ? undefined : (
            <>
              <a
                href={`/api/documents/index.csv?${documentsQuery(conditions, { explicitTab: true })}`}
                download
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                索引簿の CSV
              </a>
              <DepositEvidence initialOpen={false} primary>
                {mailAddress ? (
                  <EmailForwarding
                    address={mailAddress}
                    lastReceived={
                      lastMail &&
                      [formatDateTime(lastMail.receivedAt), lastMail.senderDomain]
                        .filter(Boolean)
                        .join(" · ")
                    }
                  />
                ) : null}
              </DepositEvidence>
            </>
          )
        }
      />
      {books ? <SectionTabs section="books" current="evidence" /> : null}
      <DocumentsSearch
        key={currentHref}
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
        statusFilters={
          <nav
            aria-label="証憑の状態"
            className="flex min-w-0 max-w-full gap-1.5 overflow-x-auto py-1"
          >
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
            {facets.statuses
              .filter(({ value }) => books || value === "voided")
              .map(({ value, count }) => (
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
        }
        displayModes={
          <nav aria-label="表示形式" className="flex shrink-0 flex-wrap gap-1.5">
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
        }
        partnerNames={partnerNames}
        kinds={facets.kinds}
        narrowed={narrowed}
        clearHref={clearHref}
        error={searchError}
      />
      <p className="num mb-2 text-[13px] text-muted">{result.total.toLocaleString("ja-JP")} 件</p>
      {result.total === 0 ? (
        narrowed ? (
          <EmptyState
            title="条件に合う証憑がありません"
            action={
              <ButtonLink href={clearHref} size="sm">
                条件を消す
              </ButtonLink>
            }
          />
        ) : (
          <EmptyState title="証憑がありません" />
        )
      ) : (
        <>
          <ArchiveSelection
            key={documentsHref(filters, view)}
            filters={documentsQuery(conditions, { explicitTab: true })}
            total={result.total}
            pageCount={result.rows.length}
          >
            {view === "table" ? (
              <DocumentsTable
                rows={result.rows}
                previewHref={previewHref}
                readingStates={readingStates}
                retentionYears={retentionYears}
              />
            ) : (
              <DocumentsGallery rows={result.rows} previewHref={previewHref} />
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
      {detail && previewRow ? (
        <EvidencePreviewSheet
          title={detail.displayPartnerName ?? documentTitle(detail)}
          description={[
            DOCUMENT_KIND_LABELS[detail.kind],
            detail.txnDate ? formatDate(detail.txnDate) : null,
            detail.amount !== null ? `${formatYenDisplay(detail.amount)} 円` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          closeHref={currentHref}
          footer={
            <>
              <ButtonLink size="sm" href={`/books/evidence/${detail.id}`}>
                詳細を開く
              </ButtonLink>
              {books && canRecord ? (
                <ButtonLink
                  size="sm"
                  variant="primary"
                  href={`/record?type=expense&document=${encodeURIComponent(detail.id)}`}
                >
                  経費を記録
                </ButtonLink>
              ) : null}
            </>
          }
        >
          <DocumentPreview
            id={detail.id}
            title={documentTitle(detail)}
            mime={detail.mime}
            sha256={detail.sha256}
            byteSize={detail.byteSize}
            compact
          />
          <dl className="mt-4 divide-y divide-border border-y border-border text-sm">
            <div className="grid grid-cols-[6rem_1fr] gap-2 py-2">
              <dt className="font-semibold">状態</dt>
              <dd>{DOCUMENT_GALLERY_STATUS_LABELS[previewRow.galleryStatus]}</dd>
            </div>
            <div className="grid grid-cols-[6rem_1fr] gap-2 py-2">
              <dt className="font-semibold">預けた日</dt>
              <dd>{formatDateTime(detail.uploadedAt)}</dd>
            </div>
            <div className="grid grid-cols-[6rem_1fr] gap-2 py-2">
              <dt className="font-semibold">保存期限</dt>
              <dd>
                {retention
                  ? `${formatDate(retention.date)}${retention.estimated ? "（目安）" : ""}`
                  : "未確定"}
              </dd>
            </div>
          </dl>
        </EvidencePreviewSheet>
      ) : null}
    </>
  );
}
