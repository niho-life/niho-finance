import {
  EMPLOYEE_FILING_TYPES,
  employeeFilingSource,
  getPrismaClient,
  SettingsError,
} from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { downloadResponse, pdfResponse } from "@/lib/pdf/download";
import { renderEmployeeFiling } from "../../../filing-pdf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function csvCell(value: string) {
  const safe = /^[\s]*[=+@-]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
}

export async function GET(
  request: Request,
  {
    params,
  }: {
    params: Promise<{ employeeId: string; kind: string }>;
  },
): Promise<Response> {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { employeeId, kind } = await params;
  const type = EMPLOYEE_FILING_TYPES.find((value) => value === kind);
  const format = new URL(request.url).searchParams.get("format");
  if (!type || (format !== "csv" && format !== "pdf"))
    return new Response("書類を選び直してください", { status: 404 });
  try {
    const source = await employeeFilingSource(getPrismaClient(), employeeId, type, {
      actor: await actor(),
    });
    if (format === "pdf") {
      return pdfResponse(
        await renderEmployeeFiling(source),
        `${type}.pdf`,
        `${source.title}_元データ.pdf`,
      );
    }
    const rows = [["項目", "内容"], ...source.fields];
    if (source.wages.length) {
      rows.push(
        [],
        [
          "支給月",
          "支払日",
          "賃金額（円）",
          "賃金支払対象期間",
          "賃金支払基礎日数",
          "基礎時間（分）",
        ],
        ...source.wages,
      );
    }
    return downloadResponse(
      "\uFEFF" + rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n",
      {
        fileName: `${type}.csv`,
        utf8FileName: `${source.title}_元データ.csv`,
        contentType: "text/csv; charset=utf-8",
      },
    );
  } catch (error) {
    if (error instanceof SettingsError) return new Response(error.message, { status: 409 });
    throw error;
  }
}
