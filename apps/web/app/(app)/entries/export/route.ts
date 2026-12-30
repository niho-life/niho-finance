import { payrollVisibility } from "@/lib/authz";
import {
  entriesFilterSchema,
  getPrismaClient,
  listJournalEntries,
  recordExport,
  todayInJapan,
  type EntrySideSummary,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, csvText, encodeCsv } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { formatDate } from "@/lib/format";
import { csvResponse } from "@/lib/pdf/download";

function spreadsheetText(text: string): string {
  return /^[\s\uFEFF]*[=+\-@]|^[\r\n\t]/u.test(text) ? "'" + text : text;
}

function sideSummary(side: EntrySideSummary | null): string {
  if (!side) return "";
  const name = side.subAccountName
    ? `${side.accountName} / ${side.subAccountName}`
    : side.accountName;
  return side.others > 0 ? `${name}（ほか ${side.others} 行）` : name;
}

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const { page, ...filters } = entriesFilterSchema.parse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  const prisma = getPrismaClient();
  const { rows } = await listJournalEntries(prisma, filters, page, await payrollVisibility());
  const csv = encodeCsv(
    csvText([
      ["日付", "摘要", "借方", "貸方", "セグメント", "金額（円）"],
      ...rows.map((row) => [
        formatDate(row.entryDate),
        spreadsheetText(row.description),
        spreadsheetText(sideSummary(row.debit)),
        spreadsheetText(sideSummary(row.credit)),
        spreadsheetText(
          row.segment ? `${row.segment.name}${row.segment.others ? " ほか" : ""}` : "",
        ),
        row.amount,
      ]),
    ]),
    "utf8",
  );
  await recordExport(
    prisma,
    { kind: "transactions", format: "csv", from: filters.from, to: filters.to, encoding: "utf8" },
    { actor: await actor() },
  );
  return csvResponse(csv, `transactions_${todayInJapan()}.csv`, CSV_CONTENT_TYPES.utf8);
}
