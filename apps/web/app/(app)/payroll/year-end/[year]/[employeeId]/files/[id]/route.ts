import { getPrismaClient, readYearEndFile } from "@niho-finance/db";
import { actor } from "@/lib/actor";
import { authorizeRoute } from "@/lib/authz";
import { plainResponse } from "../../../../../statements/_lib/route-helpers";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; year: string; employeeId: string }> },
) {
  const denied = await authorizeRoute("accountant");
  if (denied) return denied;
  const { id, year, employeeId } = await params;
  if (!/^\d{4}$/.test(year)) return plainResponse("証明書が見つかりません。", 404);
  const file = await readYearEndFile(
    getPrismaClient(),
    Number(year),
    employeeId,
    id,
    await actor(),
  );
  if (!file) return plainResponse("証明書が見つかりません。", 404);
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.mime,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-disposition": file.mime === "application/pdf" ? "attachment" : "inline",
    },
  });
}
