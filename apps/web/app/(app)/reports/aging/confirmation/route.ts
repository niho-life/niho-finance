import { payrollVisibility } from "@/lib/authz";
import {
  getPrismaClient,
  loadAgingReport,
  loadReportSource,
  recordExport,
  todayInJapan,
} from "@niho-finance/db";
import { AGING_LABELS, slashDate, type CsvCell } from "@niho-finance/reports";
import { createElement } from "react";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { pdfResponse } from "@/lib/pdf/download";
import { renderPdf } from "@/lib/pdf/render";
import { LedgerViewPdf } from "../../_pdf/ledger-view";
import { agingQuery } from "../../_lib/aging-query";

export async function GET(request: Request) {
  const denied = await authorizeRoute("viewer");
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const id = params.get("partner");
  if (!id) return new Response("取引先を選んでください", { status: 404 });
  const { asOf, side } = agingQuery(
    { asOf: params.get("asOf") ?? undefined, side: params.get("side") ?? undefined },
    todayInJapan(),
  );
  const prisma = getPrismaClient();
  const source = await loadReportSource(prisma, await payrollVisibility());
  const report = await loadAgingReport(prisma, source, side, asOf);
  const row = report.rows.find((item) => item.id === id);
  if (!row) return new Response("この基準日の残高が見つかりません", { status: 404 });
  const rows: CsvCell[][] = [
    ["内容", "発生日", "期日", "残高（円）"],
    ...row.items.map((item) => [
      item.title,
      slashDate(item.date),
      slashDate(item.dueDate),
      item.amount,
    ]),
    ...(row.unknown !== 0n ? [["期日の分からない残高", "", "", row.unknown]] : []),
    ["合計", "", "", row.total],
  ];
  const bytes = await renderPdf(
    createElement(LedgerViewPdf, {
      title: "残高確認書",
      header: {
        company: source.company.name,
        periodLabel: `${slashDate(asOf)} 現在`,
        subtitle: `${row.name} 様 · ${AGING_LABELS[side]}`,
      },
      rows,
      numeric: [3],
      totals: [rows.length - 1],
    }),
  );
  await recordExport(
    prisma,
    { kind: "aging_confirmation", format: "pdf", from: asOf, to: asOf },
    { actor: await actor() },
  );
  return pdfResponse(bytes, `balance-confirmation_${asOf.replaceAll("-", "")}.pdf`);
}
