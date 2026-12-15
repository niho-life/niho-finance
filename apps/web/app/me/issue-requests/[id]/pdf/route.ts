import { getDocumentIssueApproval } from "@niho-finance/db";
import { invoicePdfBytes } from "@/app/(app)/invoices/_lib/issued-pdf";
import { receiptPdfBytes } from "@/app/(app)/invoices/_lib/issued-receipt-pdf";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { pdfResponse } from "@/lib/pdf/download";
import { invoicePdfFileNames } from "@/lib/pdf/invoice";
import { receiptPdfFileNames } from "@/lib/pdf/receipt";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const { id } = await params;
  if (id.length > 64) return new Response(null, { status: 404 });
  const prisma = await db();
  const detail = await getDocumentIssueApproval(prisma, id, user.id);
  if (!detail || detail.row.status !== "approved") {
    return new Response("発行した書類が見つかりません", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  if (detail.document) {
    const { fileName, utf8FileName } = invoicePdfFileNames(detail.document);
    return pdfResponse(await invoicePdfBytes(prisma, detail.document), fileName, utf8FileName);
  }
  if (detail.receipt) {
    const { fileName, utf8FileName } = receiptPdfFileNames(detail.receipt);
    return pdfResponse(await receiptPdfBytes(prisma, detail.receipt), fileName, utf8FileName);
  }
  return new Response(null, { status: 404 });
}
