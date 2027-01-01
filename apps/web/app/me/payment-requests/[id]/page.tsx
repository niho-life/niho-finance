import {
  APPROVAL_SKIPPED_LABEL,
  expenseReportHistory,
  EXPENSE_REPORT_LABELS,
  getPaymentRequest,
  paymentRequestPartners,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime, formatDate, formatYenDisplay } from "@/lib/format";
import { ApplicationDecisionNote } from "../../expenses/application-decision-note";
import { PreapprovalSummary } from "../../preapprovals/reference";
import { PaymentRequestDecision } from "../forms";
import { PaymentRequestEditor, PaymentRequestEvidence } from "../request-editor";

export const metadata = { title: "支払依頼の詳細" };

export default async function PaymentRequestDetailPage({
  params,
  searchParams,
}: PageProps<"/me/payment-requests/[id]">) {
  const user = await selfServiceIdentity();
  const { id } = await params;
  const prisma = await db();
  const request = await getPaymentRequest(prisma, id, user);
  if (!request) notFound();
  const own = request.claimantId === user.id;
  const editable = own && (request.status === "draft" || request.status === "returned");
  const approver = !own && user.id === request.approverId && request.status === "pending";
  const accounting = user.role === "owner" || user.role === "accountant";
  const canCancel =
    editable ||
    (own && request.status === "pending") ||
    (accounting && request.status === "payable");
  const query = await searchParams;
  const fromActions = accounting && query.from === "actions";
  const history = expenseReportHistory(request.history);
  return (
    <>
      <SelfServiceHeader
        title={request.description || "支払依頼"}
        meta={
          request.approvalSkipped
            ? `${EXPENSE_REPORT_LABELS[request.status]} · ${APPROVAL_SKIPPED_LABEL}`
            : EXPENSE_REPORT_LABELS[request.status]
        }
        back={
          fromActions
            ? { href: "/actions?category=payment", label: "要対応" }
            : { href: "/me/expenses", label: "申請" }
        }
      />
      <ApplicationDecisionNote status={request.status} history={history} />
      {request.latestPayment ? (
        <p className="mb-3 text-sm font-semibold">
          支払 {formatDate(request.latestPayment.paidOn)} ·{" "}
          {formatYenDisplay(request.latestPayment.amount)} 円
        </p>
      ) : null}
      {request.preapproval ? (
        <div className="mb-3">
          <PreapprovalSummary
            source={request.preapproval}
            {...(approver && request.amount !== null ? { actual: request.amount } : {})}
          />
        </div>
      ) : null}
      {editable ? (
        <PaymentRequestEditor prisma={prisma} request={request} manual={query.read === "manual"} />
      ) : (
        <>
          <div className="mb-4">
            <PaymentRequestEvidence request={request} />
          </div>
          <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-muted">取引先</dt>
              <dd className="break-words">{request.preset.partnerName || "—"}</dd>
            </div>
            <div>
              <dt className="text-muted">請求額</dt>
              <dd>{formatYenDisplay(request.amount ?? 0n)} 円</dd>
            </div>
            <div>
              <dt className="text-muted">支払期日</dt>
              <dd>{formatDate(request.preset.dueDate)}</dd>
            </div>
            <div>
              <dt className="text-muted">申請者</dt>
              <dd>{request.claimant.name ?? "—"}</dd>
            </div>
          </dl>
        </>
      )}
      {approver || canCancel ? (
        <PaymentRequestDecision
          fromActions={fromActions}
          name={request.preset.partnerName}
          choices={
            approver && !request.partnerId
              ? await paymentRequestPartners(prisma, request.preset.partnerName, request.accountId)
              : null
          }
          id={id}
          approver={approver}
          canCancel={canCancel}
        />
      ) : null}
      {history.length ? (
        <details className="mt-5 text-sm">
          <summary className="cursor-pointer font-semibold">申請の履歴</summary>
          <ul className="mt-2 grid gap-1">
            {history.map(({ action, at, reason }, index) => (
              <li key={`${at}-${index}`}>
                {formatDateTime(at)} · {action}
                {reason ? ` · ${reason}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {accounting && request.payable ? (
        <details className="mt-5 text-sm">
          <summary className="cursor-pointer font-semibold">経理の詳細</summary>
          <p className="mt-2">
            <Link className="underline" href={`/payables/${request.documentId}`}>
              支払予定と仕訳を開く
            </Link>
          </p>
        </details>
      ) : null}
    </>
  );
}
