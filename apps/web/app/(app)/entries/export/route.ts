import {
  entriesFilterSchema,
  getPrismaClient,
  listJournalEntries,
  recordExport,
  todayInJapan,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES, csvText, encodeCsv } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { formatDate } from "@/lib/format";
import { csvResponse } from "@/lib/pdf/download";

function spreadsheetText(text: string): string {
  return /^[\s\uFEFF]*[=+\-@]|^[\r\n\t]/u.test(text) ? "'" + text : text;
}

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const { page, ...filters } = entriesFilterSchema.parse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  const prisma = getPrismaClient();
  const { rows } = await listJournalEntries(prisma, filters, page);
  const csv = encodeCsv(
    csvText([
      ["日付", "摘要", "借方", "貸方", "セグメント", "金額（円）"],
      ...rows.map((row) => [
        formatDate(row.entryDate),
        spreadsheetText(row.description),
        spreadsheetText(row.debit?.accountName ?? ""),
        spreadsheetText(row.credit?.accountName ?? ""),
        spreadsheetText(row.segment?.name ?? ""),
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
