import { PaymentRequestSheet, PaymentInvoiceUpload } from "../payment-requests/forms";
import {
  cardWallets,
  listCardReceipts,
  expenseLineDetails,
  EXPENSE_REPORT_LABELS,
  getExpenseReport,
  listExpenseReports,
  listPaymentRequests,
  listPreapprovalRequests,
  PREAPPROVAL_LABELS,
  preapprovalForHandoff,
} from "@niho-finance/db";
import { EXPENSE_TAX_RATES } from "@niho-finance/ledger";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { ActionMenu } from "@/components/ui/more-menu";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db, loadCompanyFeatures } from "@/lib/data";
import { formatAmountDisplay, formatDate, formatDateTime } from "@/lib/format";
import { PreapprovalSummary } from "../preapprovals/reference";
import { approvalRows, cardRow, paymentRow, reportRow } from "./application-rows";
import { ReceiptControl } from "./receipt-control";
import { ApplicationSheet } from "./application-sheet";
import { selfExpenseClaimAction } from "@/lib/expense-claim-action";
import { NewExpenseReportForm } from "./new-report";
import { ReportDetail } from "./report-detail";
import { features as appFeatures } from "@/features";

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
    others,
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
    appFeatures.find((feature) => feature.hasIssueRequestEntry)?.hasIssueRequestEntry?.(user.id) ??
      false,
    copyId ? getExpenseReport(prisma, copyId, user) : null,
    user.employeeId
      ? prisma.employee.findUnique({
          where: { id: user.employeeId },
          select: { kind: true },
        })
      : Promise.resolve(null),
    Promise.all(appFeatures.flatMap(({ applications }) => applications?.(prisma, user) ?? [])),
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
    ownerWalletId: features.books ? (ownerWallet?.id ?? null) : null,
  });
  if (
    (reportId && !report) ||
    (origin && (query.new === "1" || query.request === "new") && !source)
  )
    notFound();

  // With 経費の申請 off, only new ones stop: what was handed in stays, and can be withdrawn.
  const cards = await listCardReceipts(prisma, user);
  const [wallets, staged] = features.expenseRequests
    ? await Promise.all([
        cardWallets(prisma),
        prisma.document.findMany({
          where: {
            expenseUploaderId: user.id,
            uploadedBy: user.email,
            staging: "staged",
            status: "inbox",
          },
          select: { id: true, originalName: true },
          orderBy: { uploadedAt: "desc" },
        }),
      ])
    : [[], []];
  const card = cards.find((row) => row.id === query.card);
  if (query.card && !card) notFound();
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
    ...others.flatMap(({ waiting }) => waiting),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  const rows = [
    ...own.map(reportRow),
    ...requests.filter((row) => row.claimantId === user.id).map(paymentRow),
  ].map((row) => ({ ...row, label: EXPENSE_REPORT_LABELS[row.status] }));
  const applications = [
    ...cards.map(cardRow),
    ...rows,
    ...preapprovalRows.filter((row) => row.own),
    ...others.flatMap(({ own }) => own),
  ].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  // Someone whose own claims are recorded elsewhere still hands in card receipts here.
  const separateCard =
    features.expenseRequests && wallets.length > 0 && claimAction?.href !== "/me/expenses?new=1";
  const starts = others.flatMap((other) => other.starts);
  const header = (
    <SelfServiceHeader
      title="申請"
      actions={
        <>
          {starts.length ? (
            <ActionMenu label="ほかの申請" variant="secondary">
              {[
                { label: "支払依頼", href: "/me/payment-requests/new" },
                ...(features.preapproval
                  ? [{ label: "事前申請", href: "/me/preapprovals/new" }]
                  : []),
                ...starts,
              ].map(({ label, href }) => (
                <Link
                  key={href}
                  href={href}
                  className="flex min-h-11 items-center break-words rounded-lg px-3 text-sm font-bold hover:bg-surface-2"
                >
                  {label}
                </Link>
              ))}
            </ActionMenu>
          ) : (
            <>
              {features.preapproval ? (
                <ButtonLink href="/me/preapprovals/new">事前申請を作る</ButtonLink>
              ) : null}
              <ButtonLink href="/me/payment-requests/new">支払依頼を申請</ButtonLink>
            </>
          )}
          {separateCard ? (
            <ButtonLink href="/me/expenses?new=1" scroll={false} variant="primary">
              経費を申請
            </ButtonLink>
          ) : null}
          {claimAction && features.expenseRequests ? (
            <ButtonLink
              href={claimAction.href}
              scroll={false}
              variant={separateCard ? "secondary" : "primary"}
            >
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
      {others.map(({ list }) =>
        list ? (
          <p key={list.href} className="mb-4">
            <Link href={list.href} className="text-sm font-bold underline underline-offset-4">
              {list.label}
            </Link>
          </p>
        ) : null,
      )}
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
                <span className="num text-right text-sm">
                  {row.total === null ? null : `${formatAmountDisplay(row.total)} 円`}
                </span>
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
      {staged.length ? (
        <details className="mt-4">
          <summary className="min-h-11 cursor-pointer font-semibold">
            申請に使っていない写真 {staged.length} 件
          </summary>
          {staged.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-all">{row.originalName}</span>
              <ReceiptControl id={row.id} discard />
            </div>
          ))}
        </details>
      ) : null}
      {card ? (
        <ApplicationSheet title="会社のカード">
          <div className="min-w-0 space-y-4">
            <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="rounded border border-border bg-surface-2 px-2 py-0.5 font-medium text-text">
                {card.label}
              </span>
              提出 {formatDateTime(card.submittedAt)}
            </p>
            <div className="flex items-start justify-between gap-3 border-y border-border py-2 text-sm">
              <div className="min-w-0 break-words">
                <p>
                  {formatDate(card.spentOn.toISOString().slice(0, 10))} · {card.itemName}
                </p>
                <p className="text-xs text-muted">
                  {card.description} ·{" "}
                  {expenseLineDetails({
                    taxRate: EXPENSE_TAX_RATES.find((rate) => rate === card.taxRate) ?? "none",
                    registration:
                      card.registration === "registered"
                        ? "registered"
                        : card.registration === "none"
                          ? "none"
                          : "unknown",
                    registrationNumber: card.registrationNumber,
                  })}
                </p>
              </div>
              <span className="num shrink-0">{formatAmountDisplay(card.amount)} 円</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {card.label !== "対象外" ? (
                <ButtonLink
                  className="min-h-11"
                  href={`/me/expenses/${card.id}/receipt/${card.documentId}`}
                >
                  領収書を開く
                </ButtonLink>
              ) : null}
              {card.canWithdraw ? <ReceiptControl id={card.id} /> : null}
            </div>
          </div>
        </ApplicationSheet>
      ) : null}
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
