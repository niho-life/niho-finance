import {
  getCompanyFeatures,
  getPrismaClient,
  listDealProfit,
  recordExport,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, toCsv } from "@niho-finance/ledger";
import { percentageText } from "@niho-finance/reports";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";
import { profitFilter } from "../filter";

export async function GET(request: Request) {
  const denied = await authorizeRoute("dealProfit", { registerFirstOwner: false });
  if (denied) return denied;
  const db = getPrismaClient();
  const features = await getCompanyFeatures(db);
  if (!features.dealProfit) return new Response(null, { status: 404 });
  const filter = profitFilter(Object.fromEntries(new URL(request.url).searchParams));
  const user = await selfServiceIdentity();
  const result = await listDealProfit(db, { ...filter, userId: user.id });
  const hours = features.hours;
  const period = !!(filter.from || filter.to);
  const header = [
    "顧客",
    "案件",
    "フェーズ",
    "担当",
    "納期",
    "完了日",
    "基準",
    "受注額",
    "売上",
    "原価",
    ...(hours ? ["うち人件費"] : []),
    "粗利",
    "粗利率（％）",
    "受注残",
    "発注残",
    "見込みの売上",
    "見込みの原価",
    "見込みの粗利",
    ...(hours ? ["工数（分）", "時間単価なし"] : []),
  ];
  const rows = result.deals.map((d) => {
    const rate = percentageText(d.gross, d.sales)?.slice(0, -1);
    return [
      d.customer.name,
      d.title,
      d.stage,
      d.assigneeId && d.assignee,
      d.due,
      d.completedOn,
      result.exempt ? "税込（免税）" : "税抜",
      d.order,
      d.sales,
      d.cost,
      ...(hours ? [d.labour?.cost] : []),
      d.gross,
      rate && Number(rate),
      ...(period
        ? ["", "", "", "", ""]
        : [d.outstanding, d.purchase, d.forecastSales, d.forecastCost, d.forecast]),
      ...(hours ? [d.labour?.minutes, d.labour?.missing ? "あり" : ""] : []),
    ];
  });
  const csv = toCsv([header, ...rows]);
  await recordExport(
    db,
    { kind: "deal-profit", format: "csv", encoding: "utf8" },
    { actor: user.email },
  );
  return textResponse(csv, "deal-profit.csv", CSV_CONTENT_TYPES.utf8);
}
