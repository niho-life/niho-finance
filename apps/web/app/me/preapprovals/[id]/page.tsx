import {
  APPROVAL_SKIPPED_LABEL,
  expenseReportHistory,
  getPreapprovalRequest,
  PREAPPROVAL_LABELS,
  todayInJapan,
} from "@niho-finance/db";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ButtonLink } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatDateTime, formatYenDisplay } from "@/lib/format";
import { ApplicationDecisionNote } from "../../expenses/application-decision-note";
import { PreapprovalDecision, PreapprovalForm } from "../controls";

export const metadata = { title: "事前申請の詳細" };

export default async function PreapprovalDetailPage({
  params,
}: PageProps<"/me/preapprovals/[id]">) {
  const user = await selfServiceIdentity();
  const { id } = await params;
  const request = await getPreapprovalRequest(await db(), id, user);
  if (!request) notFound();
  const owner = request.claimantId === user.id;
  const edit = owner && (request.status === "draft" || request.status === "returned");
  const review = request.status === "pending" && request.approverId === user.id;
  const handoff = owner && request.status === "approved";
  const plannedOn = request.plannedOn.toISOString().slice(0, 10);
  const reimbursement = request.method === "reimbursement";
  const next = reimbursement ? "new=1" : "request=new";
  const history = expenseReportHistory(request.history);
  return (
    <>
      <PageHeader
        title={request.title}
        meta={`事前申請 · ${PREAPPROVAL_LABELS[request.status]}`}
        back={{ href: "/me/expenses", label: "申請" }}
        actions={
          handoff ? (
            <ButtonLink
              href={`/me/expenses?${next}&preapproval=${encodeURIComponent(id)}`}
              variant="primary"
            >
              {reimbursement ? "立替精算を作る" : "支払依頼を作る"}
            </ButtonLink>
          ) : null
        }
      />
      <ApplicationDecisionNote status={request.status} history={history} />
      <dl className="mb-5 grid max-w-xl grid-cols-2 gap-4 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-muted">申請者</dt>
          <dd>{request.claimant.name ?? "申請者"}</dd>
        </div>
        {request.approver?.name ? (
          <div>
            <dt className="text-muted">承認者</dt>
            <dd>{request.approver.name}</dd>
          </div>
        ) : null}
        {request.approvalSkipped ? (
          <div>
            <dt className="text-muted">承認</dt>
            <dd>{APPROVAL_SKIPPED_LABEL}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-muted">予定日</dt>
          <dd>{formatDate(plannedOn)}</dd>
        </div>
        <div>
          <dt className="text-muted">概算額</dt>
          <dd className="num">{formatYenDisplay(request.estimatedAmount)} 円</dd>
        </div>
        <div>
          <dt className="text-muted">支払方法</dt>
          <dd>{reimbursement ? "立替" : "請求書払い"}</dd>
        </div>
        {!edit ? (
          <div className="col-span-full">
            <dt className="text-muted">目的</dt>
            <dd className="whitespace-pre-wrap break-words">{request.purpose}</dd>
          </div>
        ) : null}
        {!edit && request.memo ? (
          <div className="col-span-full">
            <dt className="text-muted">メモ</dt>
            <dd className="whitespace-pre-wrap break-words">{request.memo}</dd>
          </div>
        ) : null}
        {request.attachment ? (
          <div className="col-span-full">
            <dt className="text-muted">添付</dt>
            <dd>
              <Link href={`/me/preapprovals/${id}/attachment`} className="break-words underline">
                {request.attachment.name}
              </Link>
            </dd>
          </div>
        ) : null}
      </dl>
      {edit ? (
        <PreapprovalForm
          key={request.revision}
          request={{ ...request, plannedOn, estimatedAmount: String(request.estimatedAmount) }}
          today={todayInJapan()}
        />
      ) : null}
      {review || (owner && request.status === "pending") ? (
        <PreapprovalDecision id={id} revision={request.revision} review={review} />
      ) : null}
      {history.length ? (
        <details className="mt-5 text-sm">
          <summary className="cursor-pointer font-semibold">申請の履歴</summary>
          <ul className="mt-2 grid gap-2">
            {history.map(({ action, at, reason }, index) => (
              <li key={`${at}-${index}`}>
                {formatDateTime(at)} · {action}
                {reason ? ` · ${reason}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
