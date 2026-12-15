import { getPayrollRun, getPrismaClient, recordExport } from "@niho-finance/db";
import { toCsv } from "@niho-finance/ledger";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { csvResponse } from "@/lib/pdf/download";
import { plainResponse } from "../../../statements/_lib/route-helpers";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id } = await params;
  const prisma = getPrismaClient();
  const run = await getPayrollRun(prisma, id);
  if (!run) return plainResponse("支給が見つかりません。", 404);

  const csv = toCsv([
    ["氏名", "基本給", "通勤手当", "総支給", "控除計", "差引支給"],
    ...run.items.map(({ name, input, result }) => [
      name,
      input.breakdown?.basePay ?? input.taxablePay,
      input.breakdown?.commutePay ?? input.nonTaxablePay,
      result.grossPay,
      result.totalDeductions,
      result.netPay,
    ]),
  ]);
  await recordExport(
    prisma,
    { kind: "payroll-runs", format: "csv", from: run.paymentDate, to: run.paymentDate },
    { actor: await actor() },
  );
  return csvResponse(
    new TextEncoder().encode(csv),
    `給与の一覧_${run.payMonth}.csv`,
    "text/csv; charset=utf-8",
  );
}
