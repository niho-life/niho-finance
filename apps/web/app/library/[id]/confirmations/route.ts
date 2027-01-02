import { libraryConfirmationCsvRows } from "@niho-finance/db";
import { toCsv } from "@niho-finance/ledger";
import { CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { db } from "@/lib/data";
import { formatDateTime } from "@/lib/format";
import { textResponse } from "@/lib/pdf/download";

export async function GET(
  request: Request,
  { params }: RouteContext<"/library/[id]/confirmations">,
) {
  const denied = await authorizeRoute("library");
  if (denied) return denied;
  const { id: itemId } = await params;
  const requestId = new URL(request.url).searchParams.get("request");
  const data =
    requestId &&
    (await libraryConfirmationCsvRows(await db(), await selfServiceIdentity("library"), {
      itemId,
      requestId,
    }));
  if (!data) return new Response(null, { status: 404 });
  const csv = toCsv([
    ["名前", "状態", "版", "確認した日時"],
    ...data.rows.map((row) => [
      row.name,
      row.status,
      row.versionNo,
      row.confirmedAt ? formatDateTime(row.confirmedAt) : null,
    ]),
  ]);
  const name = data.itemName.replace(/[\\/:*?"<>|]/g, "_");
  return textResponse(csv, name + "_" + data.versionNo + "版_確認.csv", CSV_CONTENT_TYPES.utf8);
}
