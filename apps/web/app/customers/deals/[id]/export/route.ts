import {
  fromDbDate,
  getCompanyFeatures,
  getDealProfit,
  getPrismaClient,
  recordExport,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, toCsv } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";
import { referenceOnly } from "../../../profit/record";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorizeRoute("dealProfit", { registerFirstOwner: false });
  if (denied) return denied;
  const db = getPrismaClient();
  if (!(await getCompanyFeatures(db)).dealProfit) return new Response(null, { status: 404 });
  const { id } = await params;
  const result = await getDealProfit(db, id);
  if (!result) return new Response(null, { status: 404 });
  const { deal, orders, items, rows, labourMonths } = result;
  const csvRows: (string | bigint | null | undefined)[][] = [
    ["区分", "日付", "種類", "番号", "件名", "取引先", "額", "状態", "参考額"],
  ];
  for (const o of orders)
    csvRows.push([
      "受注",
      fromDbDate(o.orderedOn),
      "受注",
      o.orderNumber,
      o.title,
      deal.customer.name,
      o.amount + (result.exempt ? o.taxAmount : 0n),
      o.revised ? "見積書取消済み" : "受注済み",
    ]);
  if (!orders.length && deal.ordered)
    csvRows.push([
      "受注",
      deal.closedOn,
      "案件",
      "",
      deal.title,
      deal.customer.name,
      deal.order,
      deal.order === null ? "金額未定" : "受注済み",
    ]);
  for (const r of rows) {
    const reference = referenceOnly(r);
    for (const cost of [false, true]) {
      if (!r.mixed && cost !== r.purchase) continue;
      const amount = cost ? r.cost : r.sales;
      csvRows.push([
        cost ? "原価" : "売上",
        r.date,
        r.label,
        r.number,
        r.title,
        r.party?.name,
        reference ? null : amount,
        r.status || "登録済み",
        reference ? (r.amount ?? r.allocated) : null,
      ]);
    }
  }
  for (const item of items)
    csvRows.push([
      item.kind === "sales" ? "売上" : "原価",
      fromDbDate(item.occurredOn),
      "手入力",
      "",
      item.description,
      "",
      item.amount,
      "登録済み",
    ]);
  for (const m of labourMonths)
    csvRows.push([
      "人件費",
      m.month,
      "工数",
      "",
      deal.title,
      "",
      m.cost,
      m.cost === null ? "時間単価なし" : "集計済み",
    ]);
  const csv = toCsv(csvRows);
  await recordExport(
    db,
    { kind: "deal-detail", dealId: id, format: "csv", encoding: "utf8" },
    { actor: (await selfServiceIdentity()).email },
  );
  return textResponse(csv, "deal-detail.csv", CSV_CONTENT_TYPES.utf8);
}
