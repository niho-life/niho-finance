import { expenseReportLines, getExpenseReport, getPrismaClient } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { getDocumentStorage } from "@niho-finance/storage";

export async function GET(
  _request: Request,
  context: RouteContext<"/me/expenses/[id]/receipt/[documentId]">,
) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { id, documentId } = await context.params;
  const user = await selfServiceIdentity();
  const db = getPrismaClient();
  const report = await getExpenseReport(db, id, user);
  if (!report || !expenseReportLines(report.lines).some((line) => line.documentId === documentId)) {
    const card = await db.cardReceipt.findFirst({
      where: {
        id,
        documentId,
        submitterId: user.id,
        document: { OR: [{ expenseDecision: null }, { expenseDecision: true }] },
      },
      select: { id: true },
    });
    if (!card) return new Response(null, { status: 404 });
  }
  const document = await db.document.findFirst({
    where: { id: documentId, status: { not: "voided" } },
    select: { storageKey: true, mime: true },
  });
  if (!document) return new Response(null, { status: 404 });
  const bytes = await getDocumentStorage().read(document.storageKey);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": document.mime,
      "content-disposition": "inline",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
