import {
  getCompanyFeatures,
  getPrismaClient,
  recordExport,
  customerExport,
  customerExportKinds,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";
import { monthKind } from "../view";

export async function GET(request: Request) {
  const denied = await authorizeRoute("owner", { registerFirstOwner: false });
  if (denied) return denied;
  const db = getPrismaClient();
  if (!(await getCompanyFeatures(db)).customers) return new Response(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const kind = params.get("kind");
  if (kind !== "customers" && kind !== "records" && kind !== "deals")
    return new Response(null, { status: 400 });
  const months =
    kind === "deals" && params.get("view") === "month"
      ? { kind: monthKind(params.get("status")), assigneeId: params.get("assigneeId") ?? undefined }
      : undefined;
  const { csv, count } = await customerExport(db, kind, months);
  await recordExport(
    db,
    { kind: customerExportKinds[kind], format: "csv", encoding: "utf8", count },
    { actor: (await selfServiceIdentity()).email },
  );
  return textResponse(csv, kind + ".csv", CSV_CONTENT_TYPES.utf8);
}
