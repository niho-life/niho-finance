import { createElement } from "react";
import {
  getPrismaClient,
  getCompanyFeatures,
  loadPaidLeave,
  recordExport,
  todayInJapan,
} from "@niho-finance/db";
import { CSV_CONTENT_TYPES } from "@niho-finance/reports";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { textResponse, pdfResponse } from "@/lib/pdf/download";
import { renderPdf } from "@/lib/pdf/render";
import { registerRows, registerCsv, RegisterPdf } from "./register";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant", { registerFirstOwner: false });
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const year = Number(params.get("year"));
  const format = params.get("format");
  if (
    !Number.isInteger(year) ||
    year < 1000 ||
    year > Number(todayInJapan().slice(0, 4)) ||
    (format !== "pdf" && format !== "csv")
  )
    return new Response(null, { status: 400 });
  const db = getPrismaClient();
  if (!(await getCompanyFeatures(db)).paidLeave) return new Response(null, { status: 404 });
  const actor = await selfServiceIdentity();
  const data = await loadPaidLeave(db, actor);
  const rows = registerRows(
    data.rows.map((row) => ({ ...row, history: row.history.filter((h) => h.date <= data.today) })),
    year,
  );
  const file = "paid-leave_" + year + "." + format;
  const response =
    format === "csv"
      ? textResponse(registerCsv(rows), file, CSV_CONTENT_TYPES.utf8)
      : pdfResponse(
          await renderPdf(
            createElement(RegisterPdf, {
              company: (await db.company.findFirstOrThrow({ select: { name: true } })).name,
              year,
              rows,
            }),
          ),
          file,
        );
  await recordExport(
    db,
    {
      kind: "paid-leave",
      format,
      from: (year + "-01-01") as `${number}-01-01`,
      to: (year + "-12-31") as `${number}-12-31`,
    },
    { actor: actor.email },
  );
  return response;
}
