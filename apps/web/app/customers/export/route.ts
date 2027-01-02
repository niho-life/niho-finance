import {
  getCompanyFeatures,
  getPrismaClient,
  recordExport,
  customerExport,
  customerExportKinds,
} from "@niho-finance/db";
import { declaration } from "@/lib/own/declaration";
import { display } from "@/lib/own/items";
import { CSV_CONTENT_TYPES } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";

export async function GET(request: Request) {
  const denied = await authorizeRoute("owner", { registerFirstOwner: false });
  if (denied) return denied;
  const db = getPrismaClient();
  if (!(await getCompanyFeatures(db)).customers) return new Response(null, { status: 404 });
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind !== "customers" && kind !== "records" && kind !== "deals")
    return new Response(null, { status: 400 });
  const fields =
    kind === "records" ? [] : (declaration.items[kind === "customers" ? "customer" : "deal"] ?? []);
  const { csv, count } = await customerExport(
    db,
    kind,
    fields.map((field) => ({
      ...field,
      display: (value) => (value === undefined ? "" : display(field, value)),
    })),
  );
  await recordExport(
    db,
    { kind: customerExportKinds[kind], format: "csv", encoding: "utf8", count },
    { actor: (await selfServiceIdentity()).email },
  );
  return textResponse(csv, kind + ".csv", CSV_CONTENT_TYPES.utf8);
}
