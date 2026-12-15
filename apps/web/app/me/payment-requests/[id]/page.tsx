import {
  expenseReportHistory,
  EXPENSE_REPORT_LABELS,
  getPaymentRequest,
  todayInJapan,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { PaymentRequestDecision, PaymentRequestEdit } from "../forms";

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
  const [partners, taxes] = editable
    ? await Promise.all([
        prisma.partner.findMany({
          where: { isActive: true, mergedIntoId: null },
          select: { id: true, name: true },
          orderBy: { name: "asc" },
        }),
        prisma.taxCategory.findMany({
          where: { isActive: true, direction: { in: ["purchase", "none"] } },
          select: { code: true, name: true },
          orderBy: { name: "asc" },
        }),
      ])
    : [[], []];
  const query = await searchParams;
  const history = expenseReportHistory(request.history);
  return (
    <>
      <PageHeader
        title={request.description || "支払依頼"}
        meta={EXPENSE_REPORT_LABELS[request.status]}
        back={{ href: "/me/expenses", label: "申請" }}
      />
      <p className="mb-4 break-words text-sm">
        請求書{" "}
        <Link className="underline" href={`/me/payment-requests/${id}/evidence`}>
          {request.document.originalName ?? "証憑を開く"}
        </Link>
      </p>
      {editable ? (
        <>
          {query.read === "manual" ? (
            <p className="mb-3 text-sm text-muted">
              読み取れなかった項目は、請求書を見て入力してください。
            </p>
          ) : null}
          <PaymentRequestEdit
            id={id}
            values={{ ...request.preset, description: request.description }}
            partners={partners}
            taxes={taxes.map(({ code, name }) => ({ id: code, name }))}
            today={todayInJapan()}
          />
        </>
      ) : (
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-muted">取引先</dt>
            <dd className="break-words">{request.preset.partnerName}</dd>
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
      )}
      {approver || canCancel ? (
        <PaymentRequestDecision id={id} approver={approver} canCancel={canCancel} />
      ) : null}
      {history.length ? (
        <details className="mt-5 text-sm">
          <summary className="cursor-pointer font-semibold">申請の履歴</summary>
          <ul className="mt-2 grid gap-1">
            {history.map(({ action, at, reason }, index) => (
              <li key={`${at}-${index}`}>
                {formatDate(at.slice(0, 10))} · {action}
                {reason ? ` · ${reason}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {request.payable ? (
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
