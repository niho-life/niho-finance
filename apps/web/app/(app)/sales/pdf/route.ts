import { getInvoiceDetail, getReceiptPdfData, recordExport, todayInJapan } from "@niho-finance/db";
import { zipFiles, type BackupFile } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { db } from "@/lib/data";
import { zipResponse } from "@/lib/pdf/download";
import { reviewedSaleIds } from "@/lib/sales-query";
import { invoicePdfBytes } from "../../invoices/_lib/issued-pdf";
import { receiptPdfBytes } from "../../invoices/_lib/issued-receipt-pdf";

function unavailable(text: string, status: number): Response {
  return new Response(text, {
    status,
    headers: { "cache-control": "no-store", "content-type": "text/plain;charset=utf-8" },
  });
}

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const ids = reviewedSaleIds(params.getAll("id"));
  if (!ids.length) return unavailable("書類を選んでください", 400);
  const prisma = await db();
  const today = todayInJapan();
  let size = 0;
  const files: BackupFile[] = [];
  const receipts = params.get("type") === "receipt";
  for (const id of ids) {
    let data: { bytes: Uint8Array; number: string | null } | null = null;
    if (receipts) {
      const receipt = await prisma.receipt.findUnique({
        where: { id },
        select: { invoiceId: true },
      });
      const detail = receipt
        ? await getReceiptPdfData(prisma, receipt.invoiceId, { receiptId: id })
        : null;
      if (detail)
        data = { bytes: await receiptPdfBytes(prisma, detail), number: detail.receipt.number };
    } else {
      const detail = await getInvoiceDetail(prisma, id, { today });
      if (detail)
        data = {
          bytes: await invoicePdfBytes(prisma, detail),
          number: detail.issuedAt ? detail.number : null,
        };
    }
    if (!data) return unavailable("選んだ書類が見つかりません。選び直してください", 404);
    size += data.bytes.byteLength;
    if (size > 50 * 1024 * 1024) return unavailable("PDF の合計が 50 MB を超えています", 413);
    const name = (data.number ?? "下書き").replaceAll(/[^\w\p{L}-]/gu, "_");
    files.push({
      path: `${files.length + 1}-${name}.pdf`,
      content: data.bytes,
      contentType: "application/pdf",
    });
  }
  await recordExport(prisma, { kind: "sales-pdf", format: "zip" }, { actor: await actor() });
  return zipResponse(zipFiles(files), "書類.zip");
}
