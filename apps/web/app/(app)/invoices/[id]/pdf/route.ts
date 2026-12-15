import { getInvoiceDetail, todayInJapan } from "@niho-finance/db";
import { db } from "@/lib/data";
import { contentDisposition, pdfResponse } from "@/lib/pdf/download";
import { invoicePdfFileNames } from "@/lib/pdf/invoice";
import { invoicePdfBytes } from "../../_lib/issued-pdf";
import { authorizeRoute } from "@/lib/authz";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function notFound(): Response {
  return new Response("書類が見つかりません", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * 書類の PDF (18 §9, §11): shown in the browser (プレビューは PDF そのもの), or saved with
 * `?download=1`. An issued document whose PDF was kept as a 証憑 returns that copy as it was
 * stored; a draft, a void document (marked as such) or one without the copy is drawn from the
 * stored document, which an issued one never changes.
 */
export async function GET(
  request: Request,
  { params }: RouteContext<"/invoices/[id]/pdf">,
): Promise<Response> {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id } = await params;
  if (id.length > 64) return notFound();
  const prisma = await db();
  const detail = await getInvoiceDetail(prisma, id, { today: todayInJapan() });
  if (!detail) return notFound();
  const query = new URL(request.url).searchParams;
  const review = query.get("review");
  if (review !== null && review !== detail.draftReviewToken) {
    return new Response("確認した書類の内容が変わりました。詳細を読み込み直してください", {
      status: 409,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const { fileName, utf8FileName } = invoicePdfFileNames(detail);

  const bytes = await invoicePdfBytes(prisma, detail);

  const response = pdfResponse(bytes, fileName, utf8FileName);
  if (query.get("download") !== "1") {
    response.headers.set(
      "content-disposition",
      contentDisposition(fileName, utf8FileName).replace(/^attachment/, "inline"),
    );
  }
  return response;
}
