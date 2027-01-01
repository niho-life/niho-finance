import {
  SettingsError,
  getPrismaClient,
  loadOwnPayrollDelivery,
  markPayrollDeliverySeen,
} from "@niho-finance/db";
import { createElement } from "react";
import {
  bonusPayslipData,
  bonusPayslipFileNames,
  payslipData,
  payslipFileNames,
} from "@/app/(app)/payroll/_lib/payslip-lines";
import {
  formsPdfResponse,
  plainResponse,
  shortId,
} from "@/app/(app)/payroll/statements/_lib/route-helpers";
import {
  eraYearLabel,
  fileSafe,
  withholdingSlipForm,
} from "@/app/(app)/payroll/statements/_lib/statement-forms";
import { ActorError } from "@/lib/actor";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";
import { pdfResponse } from "@/lib/pdf/download";
import { PayslipDocument } from "@/lib/pdf/payslip";
import { renderPdf } from "@/lib/pdf/render";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorizeRoute("employee", { allowPayrollOnly: true });
  if (denied) return denied;
  const user = await selfServiceIdentity("payroll").catch((error: unknown) => {
    if (error instanceof ActorError) return null;
    throw error;
  });
  if (!user?.employeeId) return plainResponse("資料が見つかりません。", 404);
  const { id } = await params;
  const prisma = getPrismaClient();
  const item = await loadOwnPayrollDelivery(prisma, user.employeeId, id).catch((error: unknown) => {
    if (error instanceof SettingsError) return error;
    throw error;
  });
  if (item instanceof SettingsError) return plainResponse(item.message, 403);
  if (!item) return plainResponse("資料が見つかりません。", 404);
  if (item.state === "scheduled") return plainResponse("まだ公開されていません。", 409);
  let response: Response;
  if (item.kind === "withholding") {
    const year = Number(item.row.sourceId);
    response = await formsPdfResponse(prisma, {
      kind: "withholding-slip",
      year,
      title: `${eraYearLabel(year)} 給与所得の源泉徴収票`,
      author: item.slip.slip.payer.name,
      forms: [withholdingSlipForm(item.slip, "recipient")],
      fileName: {
        ascii: `withholding-slip_${year}_${shortId(user.employeeId)}.pdf`,
        utf8: `源泉徴収票_${year}年分_${fileSafe(item.slip.employee.name)}.pdf`,
      },
    });
  } else {
    const [data, names] =
      item.kind === "monthly"
        ? [payslipData(item.slip), payslipFileNames(item.slip)]
        : [bonusPayslipData(item.slip), bonusPayslipFileNames(item.slip)];
    const bytes = await renderPdf(createElement(PayslipDocument, { payslip: data }));
    response = pdfResponse(bytes, names.ascii, names.utf8);
  }
  await markPayrollDeliverySeen(prisma, user.employeeId, id, { actor: user.email });
  return response;
}
