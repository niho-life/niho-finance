import {
  getPrismaClient,
  workflowExport,
  WORKFLOW_STATUS_LABELS,
  recordExport,
  type WorkflowStatus,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, toCsv, isCalendarDate } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const user = await selfServiceIdentity();
  const db = getPrismaClient();
  const params = new URL(request.url).searchParams;
  const formId = params.get("form");
  const status = params.get("status");
  const from = params.get("from");
  const to = params.get("to");
  if (
    !formId ||
    (status && !Object.hasOwn(WORKFLOW_STATUS_LABELS, status)) ||
    (from && !isCalendarDate(from)) ||
    (to && !isCalendarDate(to))
  )
    return new Response(null, { status: 400 });
  const rows = await workflowExport(db, user, {
    formId,
    ...(status ? { status: status as WorkflowStatus } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
  });
  if (!rows) return new Response(null, { status: 404 });
  const csv = toCsv(rows);
  await recordExport(
    db,
    { kind: "workflow", format: "csv", encoding: "utf8", count: rows.length - 1 },
    { actor: user.email },
  );
  return textResponse(csv, "requests.csv", CSV_CONTENT_TYPES.utf8);
}
