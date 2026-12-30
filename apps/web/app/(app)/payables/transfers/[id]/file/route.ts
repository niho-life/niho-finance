import { downloadTransferBatch, getPrismaClient } from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";

export async function GET(
  _request: Request,
  context: RouteContext<"/payables/transfers/[id]/file">,
) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id } = await context.params;
  const db = getPrismaClient();
  const batch = await db.transferBatch.findUnique({ where: { id }, select: { kind: true } });
  if (!batch) return new Response(null, { status: 404 });
  if (batch.kind !== "general") {
    const denied = await authorizeRoute("payroll");
    if (denied) return denied;
  }
  const download = await downloadTransferBatch(db, id, await actor(), {
    payrollDetail: batch.kind !== "general",
  });
  if (!download) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(download.bytes), {
    headers: {
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="${download.fileName}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
