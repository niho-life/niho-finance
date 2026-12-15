import {
  getCompany,
  getPrismaClient,
  getSetupProgress,
  loadCurrentFiscalYear,
  loadFixedAssetLedger,
  loadFixedAssetSchedules,
  loadScheduleYears,
  recordExport,
  todayInJapan,
} from "@niho-finance/db";
import {
  CSV_CONTENT_TYPES,
  csvText,
  encodeCsv,
  fixedAssetLedgerCsvRows,
  fixedAssetScheduleCsvRows,
  reportFileName,
} from "@niho-finance/reports";
import { redirect } from "next/navigation";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { formatDate } from "@/lib/format";
import { csvResponse, pdfResponse } from "@/lib/pdf/download";
import { renderPdf } from "@/lib/pdf/render";
import { createElement } from "react";
import { FixedAssetPdf } from "../_components/fixed-asset-pdf";

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("viewer", { registerFirstOwner: false });
  if (denied) return denied;
  const db = getPrismaClient();
  if (!(await getSetupProgress(db)).ready) redirect("/setup");
  const params = new URL(request.url).searchParams;
  const view = params.get("view") === "schedule" ? "schedule" : "ledger";
  const format = params.get("format");
  if (format !== "csv" && format !== "pdf") redirect("/closing/assets");
  const years = await loadScheduleYears(db);
  const yearNo = params.get("year");
  const year = yearNo
    ? years.find((candidate) => String(candidate.no) === yearNo)
    : ((await loadCurrentFiscalYear(db, todayInJapan())) ?? years.at(-1));
  if (!year) redirect("/closing/assets");
  const ledger = view === "ledger" && year ? await loadFixedAssetLedger(db, year.id) : null;
  const rows = ledger
    ? fixedAssetLedgerCsvRows(
        params.get("scope") === "active"
          ? ledger.rows.filter((row) => row.disposedAt === null || row.disposedAt > year.endDate)
          : ledger.rows,
      )
    : fixedAssetScheduleCsvRows(
        (await loadFixedAssetSchedules(db)).map((asset) => ({
          ...asset,
          periods: asset.periods.filter((period) => period.startDate >= year.startDate),
        })),
      );
  const name = reportFileName(
    ledger ? "fixed-assets" : "depreciation-schedule",
    year.startDate,
    year.endDate,
    format,
  );
  const title = ledger ? "固定資産台帳" : "年度別の償却予定";
  const periodLabel = ledger
    ? `第 ${ledger.fiscalYear.no} 期（${formatDate(ledger.fiscalYear.startDate)} 〜 ${formatDate(ledger.fiscalYear.endDate)}）`
    : "円";
  const response =
    format === "csv"
      ? csvResponse(encodeCsv(csvText(rows), "utf8"), name, CSV_CONTENT_TYPES.utf8)
      : pdfResponse(
          await renderPdf(
            createElement(FixedAssetPdf, {
              rows,
              title,
              company: (await getCompany(db))?.name ?? "",
              periodLabel,
              schedule: ledger === null,
            }),
          ),
          name,
        );
  await recordExport(
    db,
    {
      kind: ledger ? "fixed-assets" : "depreciation-schedule",
      format,
      fiscalYearNo: ledger?.fiscalYear.no,
      from: ledger?.fiscalYear.startDate,
      to: ledger?.fiscalYear.endDate,
      encoding: format === "csv" ? "utf8" : null,
    },
    { actor: await actor() },
  );
  return response;
}
