import { exportInvoiceCsv, getPrismaClient, recordExport } from "@niho-finance/db";
import { authorizeRoute } from "@/lib/authz";
import { actor } from "@/lib/actor";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id } = await params;
  const prisma = getPrismaClient();
  const csv = await exportInvoiceCsv(prisma, { id });
  if (!csv.rows) return new Response(null, { status: 404 });
  await recordExport(
    prisma,
    { kind: "invoices", format: "csv", encoding: "utf8" },
    { actor: await actor() },
  );
  return new Response(new Uint8Array(csv.content), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="invoice.csv"',
      "Cache-Control": "private, no-store",
    },
  });
}
