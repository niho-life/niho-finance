import { PaymentRequestSheet, PaymentInvoiceUpload } from "../payment-requests/forms";
import {
  EXPENSE_REPORT_LABELS,
  getExpenseReport,
  listExpenseReports,
  listPaymentRequests,
  listPreapprovalRequests,
  PREAPPROVAL_LABELS,
  preapprovalForHandoff,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDateTime } from "@/lib/format";
import { PreapprovalSummary } from "../preapprovals/reference";
import { approvalRows, paymentRow, reportRow } from "./application-rows";
import { ApplicationSheet } from "./application-sheet";
import { selfExpenseClaimAction } from "@/lib/expense-claim-action";
import { NewExpenseReportForm } from "./new-report";
import { ReportDetail } from "./report-detail";
import { hasIssueRequestEntry } from "../issue-requests/entry";

export const metadata = { title: "申請" };

export default async function SelfExpenseList({ searchParams }: PageProps<"/me/expenses">) {
  const user = await selfServiceIdentity();
  const prisma = await db();
  const query = await searchParams;
  const reportId = typeof query.report === "string" && query.new !== "1" ? query.report : null;
  const copyId = typeof query.copy === "string" && query.new === "1" ? query.copy : null;
  const origin = typeof query.preapproval === "string" ? query.preapproval : null;
  const [
    { own, approvals },
    requests,
    report,
    preapprovals,
    features,
    source,
    issueRequests,
    copy,
    linkedEmployee,
  ] = await Promise.all([
    listExpenseReports(prisma, user),
    listPaymentRequests(prisma, user, "self_service"),
    reportId ? getExpenseReport(prisma, reportId, user) : null,
    listPreapprovalRequests(prisma, user.id),
    loadCompanyFeatures(),
    origin && (query.new === "1" || query.request === "new")
      ? preapprovalForHandoff(
          prisma,
          origin,
          user.id,
          query.request === "new" ? "invoice" : "reimbursement",
        )
      : null,
    hasIssueRequestEntry(user.id),
    copyId ? getExpenseReport(prisma, copyId, user) : null,
    user.employeeId
      ? prisma.employee.findUnique({
          where: { id: user.employeeId },
          select: { kind: true },
        })
      : Promise.resolve(null),
  ]);
  const ownerWallet =
    linkedEmployee?.kind === "officer" && (user.role === "owner" || user.role === "accountant")
      ? await prisma.wallet.findFirst({
          where: { kind: "owner", isActive: true },
          select: { id: true },
        })
      : null;
  const claimAction = selfExpenseClaimAction({
    employeeKind: linkedEmployee?.kind,
    role: user.role,
    ownerWalletId: ownerWallet?.id ?? null,
  });
  if (
    (reportId && !report) ||
    (origin && (query.new === "1" || query.request === "new") && !source)
  )
    notFound();

  const preapprovalRows = preapprovals.map((row) => ({
    id: row.id,
    title: row.title,
    kind: "事前申請",
    date: row.createdAt,
    updatedAt: row.updatedAt,
    label: PREAPPROVAL_LABELS[row.status],
    href: `/me/preapprovals/${row.id}`,
    total: row.estimatedAmount,
    detail: null,
    applicant: row.claimant.name,
    own: row.claimantId === user.id,
  }));
  const waiting = [
    ...approvalRows(approvals, requests, user.id),
    ...preapprovalRows.filter((row) => !row.own),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const rows = [
    ...own.map(reportRow),
    ...requests.filter((row) => row.claimantId === user.id).map(paymentRow),
  ].map((row) => ({ ...row, label: EXPENSE_REPORT_LABELS[row.status] }));
  const applications = [...rows, ...preapprovalRows.filter((row) => row.own)].sort(
    (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
  );

  const header = (
    <SelfServiceHeader
      title="申請"
      actions={
        <>
          {features.preapproval ? (
            <ButtonLink href="/me/preapprovals/new">事前申請を作る</ButtonLink>
          ) : null}
          <ButtonLink href="/me/payment-requests/new">支払依頼を申請</ButtonLink>
          {claimAction ? (
            <ButtonLink href={claimAction.href} scroll={false} variant="primary">
              {claimAction.label}
            </ButtonLink>
          ) : null}
        </>
      }
    />
  );

  return (
    <>
      {header}
      {issueRequests ? (
        <p className="mb-4">
          <Link
            href="/me/issue-requests"
            className="text-sm font-bold underline underline-offset-4"
          >
            書類の発行申請
          </Link>
        </p>
      ) : null}
      {waiting.length ? (
        <section aria-labelledby="waiting-title" className="mb-6">
          <h2 id="waiting-title" className="mb-2 font-bold">
            承認する申請 {waiting.length} 件
          </h2>
          <ul className="divide-y divide-border border-y border-border">
            {waiting.map((row) => (
              <li
                key={row.href}
                className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 px-1 py-2"
              >
                <div className="min-w-0 break-words">
                  <p className="text-sm font-semibold">{row.applicant ?? "申請者"}</p>
                  <p className="text-xs text-muted">
                    {formatDateTime(row.date).slice(0, 10)} · {row.title} · {row.kind}
                  </p>
                </div>
                <span className="num text-right text-sm">{formatAmountDisplay(row.total)} 円</span>
                <ButtonLink size="sm" href={row.href} aria-label={`${row.title}の承認を開く`}>
                  開く
                </ButtonLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <table className="w-full table-fixed text-sm">
        <thead className="border-b border-border text-xs text-muted">
          <tr>
            <th scope="col" className="px-1 py-2 text-left font-medium">
              内容
            </th>
            <th scope="col" className="w-28 px-1 py-2 text-right font-medium">
              金額（円）
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border border-b border-border">
          {applications.map((row) => (
            <tr key={row.href} className="hover:bg-surface-2">
              <td>
                <Link href={row.href} scroll={false} className="block break-words px-1 py-3">
                  <span className="block font-semibold">{row.title}</span>
                  <span className="text-xs text-muted">
                    {[formatDateTime(row.date).slice(0, 10), row.kind, row.detail]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Link>
              </td>
              <td className="num px-1 py-3 text-right">
                <span className="block">{formatAmountDisplay(row.total)}</span>
                <span className="inline-flex rounded border border-border bg-surface-2 px-1.5 py-0.5 text-xs text-muted">
                  {row.label}
                </span>
              </td>
            </tr>
          ))}
          {!applications.length ? (
            <tr>
              <td colSpan={2} className="px-1 py-4 text-muted">
                申請はありません
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
      {query.new === "1" ? (
        <NewExpenseReportForm
          copy={copy?.claimantId === user.id ? copy : null}
          sheet
          source={source}
        />
      ) : null}
      {query.request === "new" ? (
        <PaymentRequestSheet>
          {source ? <PreapprovalSummary source={source} /> : null}
          <PaymentInvoiceUpload preapprovalId={source?.id} />
        </PaymentRequestSheet>
      ) : null}
      {report ? (
        <ApplicationSheet title={report.title}>
          <ReportDetail report={report} user={user} sheet />
        </ApplicationSheet>
      ) : null}
    </>
  );
}
