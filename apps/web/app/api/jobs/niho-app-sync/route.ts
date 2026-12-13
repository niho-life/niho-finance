import { getPrismaClient } from "@niho-finance/db";
import { verifyJobRequest } from "@/lib/jobs/auth";
import { syncNihoAppAccounting } from "@/lib/jobs/niho-app-accounting-sync";
import { isJobsService, logJobFinished, notOnThisService } from "@/lib/jobs/run";
import { methodNotAllowed } from "@/lib/jobs/stripe-sync";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  if (!isJobsService()) return notOnThisService();
  const startedAt = new Date();
  const auth = await verifyJobRequest(request);
  if (!auth.ok) {
    return Response.json(
      { ok: false, error: auth.reason },
      { status: auth.status, headers: NO_STORE },
    );
  }
  try {
    const wallets = await syncNihoAppAccounting({ db: getPrismaClient(), actor: auth.principal });
    const ok = wallets.every(({ error }) => error === null);
    logJobFinished("niho-app-sync", ok, startedAt, { wallets: wallets.length });
    return Response.json({ ok, wallets }, { headers: NO_STORE });
  } catch {
    logJobFinished("niho-app-sync", false, startedAt);
    return Response.json(
      { ok: false, error: "会計記録を同期できませんでした" },
      { headers: NO_STORE },
    );
  }
}

export function GET() {
  return methodNotAllowed();
}
