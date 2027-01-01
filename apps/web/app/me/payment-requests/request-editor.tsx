import {
  parseDocumentExtraction,
  APPROVAL_SKIPPED_LABEL,
  getPreapprovalSettings,
  resolveRequestApproval,
  SettingsError,
  todayInJapan,
  type Db,
  type getPaymentRequest,
} from "@niho-finance/db";
import Link from "next/link";
import { PaymentRequestEdit } from "./forms";

type Request = NonNullable<Awaited<ReturnType<typeof getPaymentRequest>>>;

export function PaymentRequestEvidence({ request }: { request: Request }) {
  return (
    <p className="break-words text-sm">
      <span className="mr-2 text-muted">請求書</span>
      <Link className="underline" href={`/me/payment-requests/${request.id}/evidence`}>
        {request.document.originalName ?? "証憑を開く"}
      </Link>
    </p>
  );
}

export async function PaymentRequestEditor({
  prisma,
  request,
  manual,
}: {
  prisma: Db;
  request: Request;
  manual: boolean;
}) {
  const [partners, preferences, approval] = await Promise.all([
    prisma.partner.findMany({
      where: { isActive: true, mergedIntoId: null },
      select: { id: true, name: true, isIndividual: true, withholdingKind: true },
      orderBy: { name: "asc" },
    }),
    getPreapprovalSettings(prisma),
    resolveRequestApproval(prisma, request.claimantId).catch((error: unknown) => {
      if (error instanceof SettingsError) return null;
      throw error;
    }),
  ]);
  const approverId = approval?.approverId;
  const approver = approverId
    ? await prisma.user.findUnique({ where: { id: approverId }, select: { name: true } })
    : null;
  const reading = parseDocumentExtraction(request.document.extraction)?.reading;
  return (
    <div className="grid gap-3">
      <PaymentRequestEvidence request={request} />
      {manual || !reading ? (
        <p className="text-xs text-muted">読み取れなかった項目あり · 請求書を確認</p>
      ) : (
        <p className="text-xs text-muted">読み取り済み · 請求書と照合</p>
      )}
      <PaymentRequestEdit
        id={request.id}
        values={{ ...request.preset, description: request.description }}
        partners={partners}
        skipped={approval?.kind === "skipped"}
        approvalStatus={
          approval?.kind === "skipped"
            ? APPROVAL_SKIPPED_LABEL
            : approverId
              ? `承認者 ${approver?.name || "設定済み"}`
              : "承認者 未設定"
        }
        threshold={preferences.enabled && !request.preapproval ? preferences.threshold : null}
        today={todayInJapan()}
      />
    </div>
  );
}
