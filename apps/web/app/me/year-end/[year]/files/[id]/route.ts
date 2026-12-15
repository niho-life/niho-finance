import { getPrismaClient, readYearEndFile } from "@niho-finance/db";
import { authorizeRoute, selfServiceIdentity } from "@/lib/authz";

export async function GET(
  _request: Request,
  {
    params,
  }: {
    params: Promise<{ id: string; year: string }>;
  },
) {
  const denied = await authorizeRoute("employee");
  if (denied) return denied;
  const { id, year } = await params;
  const user = await selfServiceIdentity();
  const file =
    user.employeeId && /^\d{4}$/.test(year)
      ? await readYearEndFile(getPrismaClient(), Number(year), user.employeeId, id, user.email)
      : null;
  if (!file) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.mime,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-disposition": file.mime === "application/pdf" ? "attachment" : "inline",
    },
  });
}
