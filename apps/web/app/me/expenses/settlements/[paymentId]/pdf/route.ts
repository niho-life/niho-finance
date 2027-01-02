import { getPrismaClient, loadExpenseSettlement, SettingsError } from "@niho-finance/db";
import sharp from "sharp";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { pdfResponse } from "@/lib/pdf/download";
import { renderExpenseSettlementPdf } from "@/lib/pdf/expense-settlement";
import { getDocumentStorage } from "@niho-finance/storage";

export async function GET(
  _request: Request,
  context: RouteContext<"/me/expenses/settlements/[paymentId]/pdf">,
) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { paymentId } = await context.params;
  const user = await selfServiceIdentity();
  try {
    const data = await loadExpenseSettlement(getPrismaClient(), paymentId, user);
    if (!data) return new Response(null, { status: 404 });
    const storage = getDocumentStorage();
    const images: { filename: string; bytes: Buffer }[] = [];
    const seen = new Set<string>();
    for (const { document, spentOn } of data.lines) {
      if (!document?.mime.startsWith("image/") || seen.has(document.id)) continue;
      seen.add(document.id);
      const original = await storage.read(document.storageKey);
      const bytes = await sharp(original)
        .rotate()
        .resize({ width: 1400, height: 1800, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 84 })
        .toBuffer();
      images.push({ filename: spentOn, bytes });
    }
    const pdf = await renderExpenseSettlementPdf(data, images);
    const name = data.name.replace(/[\\/:*?"<>|\r\n]/g, "_");
    return pdfResponse(pdf, "expense-settlement.pdf", `立替精算書_${data.paidOn}_${name}.pdf`);
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    return new Response(error.message, { status: 409, headers: { "cache-control": "no-store" } });
  }
}
