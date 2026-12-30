import { expenseSettlementCsv, getPrismaClient, loadExpenseSettlement } from "@niho-finance/db";
import { CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { csvResponse } from "@/lib/pdf/download";

export async function GET(_request: Request, context: { params: Promise<{ paymentId: string }> }) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { paymentId } = await context.params;
  const data = await loadExpenseSettlement(
    getPrismaClient(),
    paymentId,
    await selfServiceIdentity(),
  );
  if (!data) return new Response(null, { status: 404 });
  return csvResponse(
    expenseSettlementCsv(data).content,
    "expense-settlement.csv",
    CSV_CONTENT_TYPES.utf8,
  );
}
