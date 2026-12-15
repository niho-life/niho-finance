import { exportPartnerCsv, getPrismaClient, recordExport } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { actor } from "@/lib/actor";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { searchParams } = new URL(request.url);
  const prisma = getPrismaClient();
  const query = searchParams.get("q")?.slice(0, 100);
  const includeInactive = searchParams.get("inactive") === "1";
  const csv = await exportPartnerCsv(prisma, query, includeInactive);
  await recordExport(
    prisma,
    {
      kind: "partners",
      format: "csv",
      encoding: "utf8",
      filters: { query: query ?? null, includeInactive },
    },
    { actor: await actor() },
  );
  return new Response(new Uint8Array(csv), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="partners.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
