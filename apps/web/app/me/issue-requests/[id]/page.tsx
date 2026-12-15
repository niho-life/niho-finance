import {
  APPROVAL_SKIPPED_LABEL,
  approvalCreationChoices,
  documentPresetTypes,
  getDocumentApprovalTypes,
  getDocumentIssueApproval,
  todayInJapan,
} from "@niho-finance/db";
import { notFound } from "next/navigation";
import { InvoiceDocument } from "@/app/(app)/invoices/_components/invoice-document";
import { ButtonLink } from "@/components/ui/button";
import { SelfServiceHeader } from "@/app/me/header";
import { selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDate, formatYenDisplay } from "@/lib/format";
import { toInvoicePdfData } from "@/lib/pdf/invoice";
import { IssueRequestForm } from "../request-form";
import { IssueRequestButtons } from "./review-actions";

const STATUS = {
  draft: "下書き",
  pending: "申請中",
  returned: "差戻し",
  approved: "発行済み",
} as const;

export default async function DocumentIssueRequestPage({
  params,
}: PageProps<"/me/issue-requests/[id]">) {
  const user = await selfServiceIdentity();
  const { id } = await params;
  const prisma = await db();
  const detail = await getDocumentIssueApproval(prisma, id, user.id);
  if (!detail) notFound();
  const { row, document, values, receiptDraft, receipt, receiptSource } = detail;
  const type = documentPresetTypes.find((value) => value === row.docType);
  if (!type) notFound();
  const enabled = (await getDocumentApprovalTypes(prisma)).includes(type);
  const edit =
    row.requestedById === user.id &&
    (row.status === "draft" || row.status === "returned") &&
    (document === null || document.status === "draft");
  const review = row.approverId === user.id && row.status === "pending";
  const choices =
    edit && enabled
      ? await approvalCreationChoices(prisma, user, type)
      : { partners: [], sources: [] };
  const recipient =
    receipt?.recipient.name ??
    receiptSource?.recipientName ??
    receiptDraft?.recipientName ??
    "上様";
  const amount = receipt?.receipt.amount ?? receiptSource?.amount;
  return (
    <>
      <SelfServiceHeader
        title={row.title}
        meta={STATUS[row.status]}
        back={{ href: "/me/issue-requests", label: "書類の発行申請" }}
        actions={
          row.status === "approved" ? (
            <ButtonLink size="sm" href={`/me/issue-requests/${id}/pdf`}>
              PDF を保存
            </ButtonLink>
          ) : null
        }
      />
      <dl className="mb-4 grid gap-2 rounded-card border border-border p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted">申請者</dt>
          <dd>{row.requestedBy.name ?? row.requestedBy.email}</dd>
        </div>
        {row.approver ? (
          <div>
            <dt className="text-muted">承認者</dt>
            <dd>{row.approver.name ?? row.approver.email}</dd>
          </div>
        ) : null}
        <div>
          <dt className="text-muted">発行日</dt>
          <dd>{formatDate(row.issueDate.toISOString().slice(0, 10))}</dd>
        </div>
        {row.approvalSkipped ? (
          <div>
            <dt className="text-muted">承認</dt>
            <dd>{APPROVAL_SKIPPED_LABEL}</dd>
          </div>
        ) : null}
        {row.reason ? (
          <div>
            <dt className="text-muted">差戻しの理由</dt>
            <dd className="break-words">{row.reason}</dd>
          </div>
        ) : null}
      </dl>
      {document ? (
        <InvoiceDocument detail={toInvoicePdfData(document)} compact />
      ) : (
        <section aria-label="領収書の内容" className="rounded-card border border-border p-4">
          <h2 className="font-bold">
            {receipt ? `領収書 ${receipt.receipt.number}` : "領収書の下書き"}
          </h2>
          <p className="mt-2 break-words">宛名 {recipient}</p>
          {amount !== undefined ? <p>領収金額 {formatYenDisplay(amount)}</p> : null}
          {receiptDraft?.proviso ? (
            <p className="break-words">但し書き {receiptDraft.proviso}</p>
          ) : null}
          {receiptDraft?.note ? <p className="break-words">備考 {receiptDraft.note}</p> : null}
        </section>
      )}
      <IssueRequestButtons id={id} submit={edit && enabled} review={review} />
      {edit && enabled ? (
        <IssueRequestForm
          id={id}
          type={type}
          values={values}
          receiptDraft={receiptDraft}
          choices={choices}
          today={todayInJapan()}
        />
      ) : null}
    </>
  );
}
