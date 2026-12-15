import {
  parseDocumentExtraction,
  resolveExpenseApprover,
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
  const [partners, approverId] = await Promise.all([
    prisma.partner.findMany({
      where: { isActive: true, mergedIntoId: null },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    resolveExpenseApprover(prisma, request.claimantId).catch((error: unknown) => {
      if (error instanceof SettingsError) return null;
      throw error;
    }),
  ]);
  const approver = approverId
    ? await prisma.user.findUnique({ where: { id: approverId }, select: { name: true } })
    : null;
  const reading = parseDocumentExtraction(request.document.extraction)?.reading;
  return (
    <div className="grid gap-3">
      <PaymentRequestEvidence request={request} />
      {manual || !reading ? (
        <p className="text-xs text-muted">読み取れなかった項目は、請求書を見て入力してください。</p>
      ) : (
        <p className="text-xs text-muted">
          読み取った項目を入力しました。請求書と照らし合わせてください。
        </p>
      )}
      <PaymentRequestEdit
        id={request.id}
        values={{ ...request.preset, description: request.description }}
        partners={partners}
        approver={approverId ? approver?.name || "" : null}
        today={todayInJapan()}
      />
    </div>
  );
}
