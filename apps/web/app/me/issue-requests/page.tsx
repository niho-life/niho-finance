import { getDocumentApprovalTypes, listDocumentIssueApprovals } from "@niho-finance/db";
import { INVOICE_DOC_TYPE_LABELS, isInvoiceDocType } from "@niho-finance/ledger";
import Link from "next/link";
import { SelfServiceHeader } from "@/app/me/header";
import { EmptyState } from "@/components/ui/empty-state";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";

export const metadata = { title: "書類の発行申請" };

const STATUS = {
  draft: "下書き",
  pending: "申請中",
  returned: "差戻し",
  approved: "発行済み",
} as const;

export default async function IssueRequestsPage() {
  const applicant = await selfServiceIdentity();
  const prisma = await db();
  const [types, requests] = await Promise.all([
    getDocumentApprovalTypes(prisma),
    listDocumentIssueApprovals(prisma, applicant.id),
  ]);
  const pending = requests.filter(
    (row) => row.approverId === applicant.id && row.status === "pending",
  );
  const own = requests.filter((row) => row.requestedById === applicant.id);
  return (
    <>
      <SelfServiceHeader title="書類の発行申請" />
      {types.length ? (
        <nav aria-label="申請する書類の種類" className="mb-5 flex flex-wrap gap-2">
          {types.map((type) => (
            <Link
              key={type}
              href={`/me/issue-requests/new?type=${type}`}
              className="rounded-lg border border-border px-3 py-2 text-sm font-bold"
            >
              {type === "receipt" ? "領収書" : INVOICE_DOC_TYPE_LABELS[type]}を作る
            </Link>
          ))}
        </nav>
      ) : null}
      {(
        [
          ["要対応", pending],
          ["自分の申請", own],
        ] as const
      ).map(([heading, rows]) => (
        <section key={heading} className="my-5 space-y-2">
          <h2 className="font-bold">{heading}</h2>
          {rows.length ? (
            <ul className="divide-y divide-border rounded-card border border-border">
              {rows.map((row) => (
                <li key={row.id}>
                  <Link
                    href={`/me/issue-requests/${row.id}`}
                    className="flex min-w-0 items-center justify-between gap-3 p-3 hover:bg-surface-2"
                  >
                    <span className="min-w-0 break-words">
                      <strong>{row.title}</strong>
                      <span className="block text-xs text-muted">
                        {isInvoiceDocType(row.docType)
                          ? INVOICE_DOC_TYPE_LABELS[row.docType]
                          : "領収書"}{" "}
                        · {formatDateTime(row.updatedAt)}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm">{STATUS[row.status]}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState title="該当する申請はありません" />
          )}
        </section>
      ))}
    </>
  );
}
