import { BooksLink } from "@/components/app-shell/books-context";
import {
  AUDIT_LOG_VIEWS,
  auditLogFilterSchema,
  listAuditActors,
  listAuditLog,
} from "@niho-finance/db";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { JsonPair } from "@/components/ui/json-pair";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { AuditLogExportButton } from "./_export-button";
import { AuditFilters } from "./_filters";
import { AUDIT_COLUMNS, AUDIT_LABELS, auditHref, auditView, presentAuditRows } from "./_view";

export const metadata: Metadata = { title: "監査ログ" };

const GRIDS = {
  operations: "md:grid-cols-[142px_minmax(0,.9fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.6fr)]",
  notifications: "md:grid-cols-[142px_minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1fr)]",
  personal: "md:grid-cols-[142px_minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1fr)]",
};

export default async function AuditLogPage({ searchParams }: PageProps<"/settings/audit-log">) {
  const user = await currentUser();
  if (user.state === "unregistered") redirect("/forbidden?reason=unregistered");
  if (user.role !== "owner") redirect("/forbidden?reason=owner_only");
  const raw = await searchParams;
  const parsed = auditLogFilterSchema.parse(raw);
  const view = auditView(raw.view, parsed.entity);
  const filters = { ...parsed, entity: view === "operations" ? parsed.entity : null };
  const prisma = await db();
  const [result, actors] = await Promise.all([
    listAuditLog(prisma, { ...filters, view }, filters.page),
    view === "operations" ? listAuditActors(prisma) : [],
  ]);
  const display = await presentAuditRows(prisma, view, result.rows, actors);
  const resetHref = `/settings/audit-log?view=${view}`;
  const narrowed = auditHref(view, filters) !== resetHref;
  const grid = `grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 ${GRIDS[view]}`;
  const cells = (columns: readonly string[]) =>
    columns.map((value, index) => (
      <span
        key={index}
        className={`min-w-0 break-words ${index === 0 ? "num text-[13px] text-muted" : index > 1 ? "col-span-2 md:col-span-1" : ""}`}
      >
        {value}
      </span>
    ));

  return (
    <>
      <PageHeader
        title="監査ログ"
        back={{ href: "/settings", label: "設定" }}
        actions={
          <AuditLogExportButton
            key={auditHref(view, filters)}
            href={auditHref(view, filters, 1, "/settings/audit-log/export")}
            total={result.total}
            canIncludeValues={view === "operations"}
          />
        }
      />
      <nav
        aria-label="監査ログの表示"
        className="mb-4 inline-flex rounded-lg border border-border bg-surface-2 p-0.5"
      >
        {AUDIT_LOG_VIEWS.map((tab) => (
          <Link
            key={tab}
            href={auditHref(tab, {
              ...filters,
              entity: null,
              actor: null,
              operation: null,
              q: null,
            })}
            aria-current={tab === view ? "page" : undefined}
            className="rounded-md border border-transparent px-2.5 py-1.5 text-[13px] font-semibold text-muted hover:text-text aria-[current=page]:border-border aria-[current=page]:bg-surface aria-[current=page]:text-text"
          >
            {AUDIT_LABELS[tab]}
          </Link>
        ))}
      </nav>
      <AuditFilters
        key={auditHref(view, filters)}
        view={view}
        filters={filters}
        actors={actors}
        actorNames={display.actors}
        narrowed={narrowed}
      />
      {result.rows.length === 0 ? (
        <EmptyState
          title={narrowed ? "条件に合う監査ログがありません" : "監査ログがありません"}
          action={
            narrowed ? (
              <ButtonLink href={resetHref} size="sm">
                条件を消す
              </ButtonLink>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="overflow-hidden rounded-card border border-border">
            <li
              aria-hidden
              className={`${grid} hidden bg-surface-2 px-3.5 py-2 text-[11px] font-bold text-muted md:grid`}
            >
              {AUDIT_COLUMNS[view].map((column) => (
                <span key={column}>{column}</span>
              ))}
            </li>
            {result.rows.map((row, index) => (
              <li key={row.id} className="border-b border-border last:border-b-0">
                {view === "operations" ? (
                  <details>
                    <summary
                      className={`${grid} cursor-pointer list-none px-3.5 py-2.5 text-[14px] hover:bg-black/[0.02] [&::-webkit-details-marker]:hidden`}
                    >
                      {cells(display.cells[index] ?? [])}
                    </summary>
                    <div className="flex flex-col gap-2 px-3.5 pb-3">
                      {row.journalEntryId ? (
                        <BooksLink
                          href={`/entries/${row.journalEntryId}`}
                          className="w-fit text-[13px] font-bold underline underline-offset-4"
                        >
                          仕訳を開く
                        </BooksLink>
                      ) : null}
                      <JsonPair before={row.before} after={row.after} />
                    </div>
                  </details>
                ) : (
                  <div className={`${grid} px-3.5 py-2.5 text-[14px]`}>
                    {cells(display.cells[index] ?? [])}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <Pagination
            page={result.page}
            pageCount={result.pageCount}
            total={result.total}
            href={(page) => auditHref(view, filters, page)}
          />
        </>
      )}
    </>
  );
}
