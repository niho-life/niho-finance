import { exportPartnerCsv, getPrismaClient } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";

export async function GET(request: Request) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { searchParams } = new URL(request.url);
  const csv = await exportPartnerCsv(
    getPrismaClient(),
    searchParams.get("q")?.slice(0, 100),
    searchParams.get("inactive") === "1",
  );
  return new Response(new Uint8Array(csv), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="partners.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
