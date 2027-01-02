import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { getPrismaClient } from "@niho-finance/db";
import { authorizeRoute, currentUser } from "@/lib/authz";
import { allowed, publicUser } from "@/lib/own/access";
import { release, ownApproval } from "@/lib/own/declaration";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: RouteContext<"/own-view/[hash]">) {
  const denied = await authorizeRoute("signedIn", { registerFirstOwner: false });
  if (denied) return denied;
  const user = await currentUser();
  const { hash } = await params;
  const own = release();
  const nonce = request.headers.get("x-own-nonce");
  const refused = () => new Response(null, { status: 404 });
  if (
    !nonce ||
    !/^[a-zA-Z0-9+/]{22}==$/.test(nonce) ||
    !own ||
    own.hash !== hash ||
    !publicUser(user)
  )
    return refused();
  const { pages, cards, viewSha256 } = own.manifest;
  if (
    !pages.some((p) => allowed(user, p.access)) &&
    !(allowed(user, "viewer") && cards.some((c) => allowed(user, c.access)))
  )
    return refused();
  if (!(await ownApproval(getPrismaClient(), hash))) return refused();
  const view = await readFile(
    resolve(process.env.NIHO_FINANCE_OWN_DIR || ".own/dist", "view.html"),
  ).catch(() => null);
  if (!view || createHash("sha256").update(view).digest("hex") !== viewSha256) return refused();
  const html = view.toString("utf8");
  const marker = '<script nonce="OWN_NONCE">';
  const index = html.indexOf(marker);
  if (index < 0) return refused();
  return new Response(
    request.method === "HEAD"
      ? null
      : html.slice(0, index) + `<script nonce="${nonce}">` + html.slice(index + marker.length),
    { headers: { "Content-Type": "text/html; charset=utf-8", "X-Own-Release": hash } },
  );
}
export const HEAD = GET;
