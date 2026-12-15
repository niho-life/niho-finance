import {
  auditLogFilterSchema,
  exportAuditLog,
  getPrismaClient,
  todayInJapan,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { csvResponse } from "@/lib/pdf/download";
import { auditLogCsv } from "../_csv";

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("owner", { registerFirstOwner: false });
  if (denied) return denied;
  const { page: _page, ...filters } = auditLogFilterSchema.parse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  const rows = await exportAuditLog(getPrismaClient(), filters, await actor());
  return csvResponse(auditLogCsv(rows), `audit-log_${todayInJapan()}.csv`, CSV_CONTENT_TYPES.utf8);
}
