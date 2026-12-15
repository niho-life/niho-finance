import {
  auditLogFilterSchema,
  auditPersonalDataAccess,
  exportAuditLog,
  getPrismaClient,
  todayInJapan,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { csvResponse } from "@/lib/pdf/download";
import { auditLogCsv, auditViewCsv } from "../_csv";
import { AUDIT_COLUMNS, auditView, presentAuditRows } from "../_view";

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("owner", { registerFirstOwner: false });
  if (denied) return denied;
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const { page: _page, ...filters } = auditLogFilterSchema.parse(params);
  const view = auditView(params.view, filters.entity);
  const prisma = getPrismaClient();
  const by = await actor();
  const includeSensitive = view === "operations" && params.values === "include";
  const rows = await exportAuditLog(
    prisma,
    { ...filters, entity: view === "operations" ? filters.entity : null, view },
    by,
  );
  if (includeSensitive) {
    await auditPersonalDataAccess(prisma, by, "view", {
      id: "audit-log",
      field: "audit_log_export",
    });
  }
  const display = await presentAuditRows(prisma, view, rows);
  const csv =
    view === "operations"
      ? auditLogCsv(rows, display.actors, includeSensitive)
      : auditViewCsv(AUDIT_COLUMNS[view], display.cells);
  return csvResponse(csv, `audit-log_${todayInJapan()}.csv`, CSV_CONTENT_TYPES.utf8);
}
