import { getReceiptPdfDataById } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { db } from "@/lib/data";
import { contentDisposition, pdfResponse } from "@/lib/pdf/download";
import { receiptPdfFileNames } from "@/lib/pdf/receipt";
import { receiptPdfBytes } from "../../../../invoices/_lib/issued-receipt-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("領収書が見つかりません", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function GET(
  request: Request,
  { params }: RouteContext<"/sales/receipts/[id]/pdf">,
): Promise<Response> {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id } = await params;
  const search = new URL(request.url).searchParams;
  if (id.length > 64) return notFound();
  const prisma = await db();
  const data = await getReceiptPdfDataById(prisma, id);
  if (!data) return notFound();
  const { fileName, utf8FileName } = receiptPdfFileNames(data);

  const bytes = await receiptPdfBytes(prisma, data);

  const response = pdfResponse(bytes, fileName, utf8FileName);
  if (search.get("download") !== "1") {
    response.headers.set(
      "content-disposition",
      contentDisposition(fileName, utf8FileName).replace(/^attachment/, "inline"),
    );
  }
  return response;
}
