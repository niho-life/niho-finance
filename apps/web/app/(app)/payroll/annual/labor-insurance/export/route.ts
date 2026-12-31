import {
  getPrismaClient,
  getCompanyFeatures,
  recordExport,
  savedLaborYear,
  SettingsError,
} from "@niho-finance/db";
import { csvText, encodeCsv, CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { csvResponse, pdfResponse } from "@/lib/pdf/download";
import { laborPdf } from "../../labor/[id]/export/pdf";

export async function GET(request: Request) {
  const denied = await authorizeRoute("payroll");
  if (denied) return denied;
  const query = new URL(request.url).searchParams;
  const year = Number(query.get("year"));
  const version = Number(query.get("version"));
  const format = query.get("format");
  const prisma = getPrismaClient();
  const features = await getCompanyFeatures(prisma);
  if (
    !features.payroll ||
    !features.annualLaborRenewal ||
    !Number.isInteger(year) ||
    year < 2000 ||
    year > 9998 ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    (format !== "csv" && format !== "pdf")
  )
    return new Response("年度と保存版を確認してください", { status: 404 });
  const result = await savedLaborYear(prisma, year, version).catch((error) => {
    if (error instanceof SettingsError) return null;
    throw error;
  });
  if (!result) return new Response("保存版を確認してください", { status: 409 });
  const headers = ["氏名", "確定月", "区分", "賃金（円）", "労災（円）", "雇用（円）", "調整理由"];
  const rows = result.persons.flatMap((person) => [
    ...person.months.map((row) => [
      person.name,
      row.month,
      [
        row.prior ? "導入前" : "",
        row.bonus ? "賞与" : "給与",
        row.fallback ? "支給月" : "",
        row.fromMonth ? `${row.fromMonth}〜` : "",
      ]
        .filter(Boolean)
        .join("・"),
      String(row.amount),
      row.officer ? "" : String(row.amount),
      row.officer ? "" : String(row.insured ? row.amount : 0n),
      "",
    ]),
    [
      person.name,
      "",
      "小計",
      String(person.gross),
      String(person.labor),
      String(person.employment),
      person.adjustment?.reason ?? "",
    ],
  ]);
  rows.push(["合計", "", "", "", String(result.laborWages), String(result.employmentWages), ""]);
  const title = `${year}年度 労働保険の年度更新 第${version}版`;
  const fileName = `${title}.${format}`;
  const response =
    format === "pdf"
      ? pdfResponse(
          await laborPdf({
            title,
            name: "",
            period: `${year - 1}年4月〜${year}年3月`,
            headers,
            rows,
          }),
          fileName,
        )
      : csvResponse(
          encodeCsv(
            csvText(
              [headers, ...rows].map((row) =>
                row.map((cell) => (/^[\s]*[=+@-]/.test(cell) ? "'" + cell : cell)),
              ),
            ),
            "utf8",
          ),
          fileName,
          CSV_CONTENT_TYPES.utf8,
        );
  await recordExport(
    prisma,
    { kind: "labor-insurance-annual", format, from: `${year - 1}-04-01`, to: `${year}-03-31` },
    { actor: await actor() },
  );
  return response;
}
