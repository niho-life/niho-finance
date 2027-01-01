import { getPrismaClient, logoHash } from "@niho-finance/db";
import { connection } from "next/server";
export async function GET(request: Request) {
  await connection();
  const logo = (await getPrismaClient().company.findFirst({ select: { brandLogo: true } }))
    ?.brandLogo;
  const headers = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" };
  if (!logo) return new Response(null, { status: 404, headers });
  const version = new URL(request.url).searchParams.get("v");
  if (version && version !== logoHash(logo)) return new Response(null, { status: 404, headers });
  if (version) headers["Cache-Control"] = "public, max-age=31536000, immutable";
  return new Response(Buffer.from(logo, "base64"), {
    headers: { ...headers, "Content-Type": "image/png" },
  });
}
