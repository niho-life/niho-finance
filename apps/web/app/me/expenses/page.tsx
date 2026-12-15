import {
  expenseReportLines,
  EXPENSE_REPORT_LABELS,
  getPaymentRequest,
  listExpenseReports,
  listPaymentRequests,
} from "@niho-finance/db";
import Link from "next/link";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatYenDisplay } from "@/lib/format";
import { PaymentInvoiceUpload, PaymentRequestSheet } from "../payment-requests/forms";
import { PaymentRequestEditor } from "../payment-requests/request-editor";

export const metadata = { title: "申請" };

export default async function SelfExpenseList({ searchParams }: PageProps<"/me/expenses">) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const isAccounting = user.role === "owner" || user.role === "accountant";
  const query = await searchParams;
  const requestId = typeof query.request === "string" ? query.request : null;
  const [{ own, approvals }, requests, allExpenses, requested] = await Promise.all([
    listExpenseReports(prisma, user),
    listPaymentRequests(prisma, user),
    isAccounting
      ? prisma.expenseReport.findMany({ orderBy: { updatedAt: "desc" }, take: 100 })
      : null,
    user.role === "employee" && requestId && requestId !== "new"
      ? getPaymentRequest(prisma, requestId, user)
      : null,
  ]);
  const editableRequest =
    requested?.claimantId === user.id &&
    (requested.status === "draft" || requested.status === "returned")
      ? requested
      : null;
  const requestView = requests.map((request) => ({
    ...request,
    href: `/me/payment-requests/${request.id}`,
    kind: "支払依頼",
    title: request.description || request.document.originalName || "請求書",
    total: request.amount ?? 0n,
    applicant: request.claimant.name,
  }));
  const approvalRows = [
    ...approvals.map((row) => ({
      id: row.id,
      title: row.title,
      kind: "立替精算",
      applicant: row.claimant.name,
      href: `/me/expenses/${row.id}`,
    })),
    ...requestView.filter((row) => row.approverId === user.id && row.status === "pending"),
  ];
  const rows = [
    ...(allExpenses ?? own).map((row) => ({
      id: row.id,
      title: row.title,
      kind: "立替精算",
      href: `/me/expenses/${row.id}`,
      status: row.status,
      updatedAt: row.updatedAt,
      total: expenseReportLines(row.lines).reduce((total, line) => total + BigInt(line.amount), 0n),
    })),
    ...requestView.filter((row) => isAccounting || row.claimantId === user.id),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  return (
    <>
      <PageHeader
        title="申請"
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/me/expenses/new" variant={isAccounting ? "primary" : "secondary"}>
              立替精算を申請する
            </ButtonLink>
            {!isAccounting ? (
              <ButtonLink href="/me/expenses?request=new" scroll={false} variant="primary">
                支払依頼を申請する
              </ButtonLink>
            ) : null}
          </div>
        }
      />
      {user.role === "employee" && requestId === "new" ? (
        <PaymentRequestSheet>
          <PaymentInvoiceUpload />
        </PaymentRequestSheet>
      ) : null}
      {editableRequest ? (
        <PaymentRequestSheet>
          <PaymentRequestEditor
            prisma={prisma}
            request={editableRequest}
            manual={query.read === "manual"}
          />
        </PaymentRequestSheet>
      ) : null}
      {approvalRows.length ? (
        <section className="mb-6">
          <h2 className="mb-1 font-semibold">承認待ち {approvalRows.length} 件</h2>
          <ul className="divide-y divide-border border-y border-border">
            {approvalRows.map((row) => (
              <li key={row.id}>
                <Link href={row.href} className="grid gap-1 px-1 py-3 sm:grid-cols-[5rem_1fr_auto]">
                  <span className="text-sm text-muted">{row.kind}</span>
                  <span className="min-w-0 break-words font-medium">{row.title}</span>
                  <span className="text-sm text-muted">{row.applicant ?? "申請者"}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {rows.length ? (
        <ul className="divide-y divide-border border-y border-border">
          {rows.map((row) => (
            <li key={row.id}>
              <Link href={row.href} className="grid gap-1 px-1 py-3 sm:grid-cols-[5rem_1fr_auto]">
                <span className="text-sm text-muted">{row.kind}</span>
                <span className="min-w-0 break-words font-medium">{row.title}</span>
                <span className="text-sm text-muted">
                  {EXPENSE_REPORT_LABELS[row.status]} · {formatYenDisplay(row.total)} 円
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">申請はありません。</p>
      )}
    </>
  );
}
