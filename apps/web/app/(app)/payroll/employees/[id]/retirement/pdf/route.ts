import { fromDbDate, loadRetirement } from "@niho-finance/db";
import { createElement } from "react";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { db } from "@/lib/data";
import { pdfResponse } from "@/lib/pdf/download";
import { renderPdf } from "@/lib/pdf/render";
import { RetirementCertificate } from "./template";

export async function GET(
  _request: Request,
  { params }: RouteContext<"/payroll/employees/[id]/retirement/pdf">,
) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id } = await params;
  const payment = await loadRetirement(await db(), id, await actor(), "export");
  if (!payment) return new Response("退職手当の支給が見つかりません", { status: 404 });
  const year = fromDbDate(payment.row.paidOn).slice(0, 4);
  const bytes = await renderPdf(createElement(RetirementCertificate, { year, ...payment }));
  return pdfResponse(
    bytes,
    `retirement-certificate-${year}.pdf`,
    `${year}年分 退職所得の源泉徴収票.pdf`,
  );
}
