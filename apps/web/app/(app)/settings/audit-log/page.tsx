import {
  auditLogFilterSchema,
  listAuditActors,
  listAuditLog,
  type AuditLogFilter,
} from "@niho-finance/db";
import { visibleAuditAction, visibleAuditTarget } from "@niho-finance/ledger";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { JsonPair } from "@/components/ui/json-pair";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { currentUser } from "@/lib/authz";
import { db } from "@/lib/data";
import { displayActor, formatDateTime } from "@/lib/format";
import { AuditFilters } from "./_filters";

export const metadata: Metadata = { title: "監査ログ" };

const GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 md:grid-cols-[136px_150px_minmax(0,1.2fr)_minmax(0,0.8fr)_minmax(0,1.2fr)]";

function query(
  filters: Omit<AuditLogFilter, "page">,
  page: number,
  path = "/settings/audit-log",
): string {
  const params = new URLSearchParams();
  if (filters.entity) params.set("entity", filters.entity);
  if (filters.from) params.set("from", filters.from);
  if (filters.to) params.set("to", filters.to);
  if (filters.actor) params.set("actor", filters.actor);
  if (filters.operation) params.set("operation", filters.operation);
  if (filters.q) params.set("q", filters.q);
  if (page > 1) params.set("page", String(page));
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/**
 * 設定 › 監査ログ (11 §8): every write, newest first, by target and period. Reading adds nothing to
 * the log. A row opens to its before / after.
 */
export default async function AuditLogPage({ searchParams }: PageProps<"/settings/audit-log">) {
  const user = await currentUser();
  if (user.state === "unregistered") redirect("/forbidden?reason=unregistered");
  if (user.role !== "owner") redirect("/forbidden?reason=owner_only");
  const filters = auditLogFilterSchema.parse(await searchParams);
  const prisma = await db();
  const [result, actors] = await Promise.all([
    listAuditLog(prisma, filters, filters.page),
    listAuditActors(prisma),
  ]);
  const narrowed = query(filters, 1) !== "/settings/audit-log";

  return (
    <>
      <PageHeader
        title="監査ログ"
        back={{ href: "/settings", label: "設定" }}
        actions={
          result.total ? (
            <ButtonLink href={query(filters, 1, "/settings/audit-log/export")} size="sm" download>
              CSV で書き出す（{result.total.toLocaleString("ja-JP")} 件）
            </ButtonLink>
          ) : (
            <Button size="sm" disabled>
              CSV で書き出す（0 件）
            </Button>
          )
        }
      />
      <AuditFilters key={query(filters, 1)} filters={filters} actors={actors} narrowed={narrowed} />

      {result.rows.length === 0 ? (
        <EmptyState
          title={narrowed ? "条件に合う監査ログがありません" : "監査ログがありません"}
          description={
            narrowed ? "条件を変えるか、消してください" : "書き込みがあると、ここに残ります"
          }
          action={
            narrowed ? (
              <ButtonLink href="/settings/audit-log" size="sm">
                条件を消す
              </ButtonLink>
            ) : undefined
          }
        />
      ) : (
        <>
          <ul className="overflow-hidden rounded-card border border-border">
            <li
              aria-hidden="true"
              className={`${GRID} hidden bg-surface-2 px-3.5 py-2 text-[11px] font-bold text-muted md:grid`}
            >
              <span>日時</span>
              <span>操作</span>
              <span>対象</span>
              <span>実行者</span>
              <span>理由</span>
            </li>
            {result.rows.map((row) => {
              const label = visibleAuditAction(row.action);
              return (
                <li key={row.id} className="border-b border-border last:border-b-0">
                  <details>
                    <summary
                      className={`${GRID} cursor-pointer list-none px-3.5 py-2.5 text-[14px] hover:bg-black/[0.02] [&::-webkit-details-marker]:hidden`}
                    >
                      <span className="num text-[13px] text-muted">{formatDateTime(row.at)}</span>
                      <span className="text-right font-bold md:text-left">{label}</span>
                      <span className="col-span-2 truncate md:col-span-1">
                        {visibleAuditTarget(row.entity, row.target)}
                      </span>
                      <span className="col-span-2 truncate text-[13px] text-muted md:col-span-1">
                        {displayActor(row.actor)}
                      </span>
                      <span className="col-span-2 text-[13px] md:col-span-1">
                        {row.reason ?? "—"}
                      </span>
                    </summary>
                    <div className="flex flex-col gap-2 px-3.5 pb-3">
                      {row.journalEntryId ? (
                        <Link
                          href={`/entries/${row.journalEntryId}`}
                          className="w-fit text-[13px] font-bold underline underline-offset-4"
                        >
                          仕訳を開く
                        </Link>
                      ) : null}
                      <JsonPair before={row.before} after={row.after} />
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
          <Pagination
            page={result.page}
            pageCount={result.pageCount}
            total={result.total}
            href={(page) => query(filters, page)}
          />
        </>
      )}
    </>
  );
}
