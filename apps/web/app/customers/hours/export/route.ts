import {
  fromDbDate,
  getCompanyFeatures,
  getPrismaClient,
  readWorkHours,
  hoursReportRange,
  recordExport,
  userDisplayName,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, toCsv, formatHours, isCalendarDate } from "@niho-finance/ledger";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse } from "@/lib/pdf/download";

export async function GET(request: Request) {
  const denied = await authorizeRoute("hours", { registerFirstOwner: false });
  if (denied) return denied;
  const db = getPrismaClient();
  if (!(await getCompanyFeatures(db)).hours) return new Response(null, { status: 404 });
  const params = new URL(request.url).searchParams;
  const month = params.get("month");
  if (!month || !isCalendarDate(month + "-01") || month < "0001-06")
    return new Response(null, { status: 400 });
  const range = hoursReportRange({
    month,
    unit: params.get("unit") === "month" ? "month" : "day",
    userIds: params.getAll("user"),
    dealIds: params.getAll("deal"),
  });
  const { from, to } = range;
  const rows = await readWorkHours(db, range);
  const csv = toCsv([
    ["日付", "人", "区分", "顧客", "案件か業務", "時間（分）", "時間（H:MM）", "メモ"],
    ...rows.map((r) => [
      fromDbDate(r.workDate),
      userDisplayName(r.user),
      r.deal ? "案件" : "社内業務",
      r.deal?.customer.name,
      r.deal?.title ?? r.category?.name,
      r.minutes,
      formatHours(r.minutes),
      r.note,
    ]),
  ]);
  await recordExport(
    db,
    { kind: "work-hours", format: "csv", from, to, encoding: "utf8" },
    { actor: (await selfServiceIdentity()).email },
  );
  return textResponse(csv, "work-hours_" + month + ".csv", CSV_CONTENT_TYPES.utf8);
}
