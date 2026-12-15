import {
  loadBusinessOverviewFiling,
  loadConsumptionFiling,
  loadCorporateFiling,
  recordExport,
} from "@niho-finance/db";
import { filingCsv } from "@niho-finance/reports";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { db } from "@/lib/data";

export async function GET(request: Request): Promise<Response> {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const query = new URL(request.url).searchParams;
  const no = Number(query.get("fy"));
  const kind = query.get("kind") ?? "corporate-tax-schedules";
  if (
    !Number.isSafeInteger(no) ||
    no < 1 ||
    ![
      "corporate-tax-schedules",
      "corporate-tax-adjustments",
      "eltax-inputs",
      "consumption-tax-return",
      "corporate-business-overview",
    ].includes(kind)
  ) {
    return new Response("書き出しを選んでください", { status: 400 });
  }
  const prisma = await db();
  const year = await prisma.fiscalYear.findFirst({ where: { no }, select: { id: true } });
  if (!year) return new Response("会計期間が見つかりません", { status: 404 });
  const sections = await (async () => {
    if (kind === "corporate-business-overview")
      return [await loadBusinessOverviewFiling(prisma, year.id)];
    if (kind === "consumption-tax-return") {
      const data = await loadConsumptionFiling(prisma, year.id);
      return data?.filing ? [...data.filing.sections, data.filing.interimSection] : null;
    }
    const { filing } = await loadCorporateFiling(prisma, year.id);
    if (!filing) return null;
    if (kind === "corporate-tax-adjustments") return filing.adjustments;
    if (kind === "eltax-inputs") return filing.local;
    return [...filing.sections, ...filing.intermediate];
  })();
  if (!sections) return new Response("この期の様式はありません", { status: 404 });
  await recordExport(
    prisma,
    { kind, format: "csv", fiscalYearNo: no, encoding: "utf8" },
    { actor: await actor() },
  );
  return new Response(new Uint8Array(filingCsv(sections)), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${kind}-fy${no}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
