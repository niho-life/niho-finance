import { getPrismaClient } from "@niho-finance/db";
import { verifyJobRequest } from "@/lib/jobs/auth";
import { isJobsService, logJobFinished, notOnThisService } from "@/lib/jobs/run";
import { methodNotAllowed } from "@/lib/jobs/stripe-sync";
import { runAllNihoAppSync } from "@/lib/niho-app/sync";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const headers = { "cache-control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  if (!isJobsService()) return notOnThisService();
  const startedAt = new Date();
  const auth = await verifyJobRequest(request);
  if (!auth.ok) {
    logJobFinished("niho-app-sync", false, startedAt, { status: auth.status });
    return Response.json({ ok: false, error: auth.reason }, { status: auth.status, headers });
  }
  try {
    const outcomes = await runAllNihoAppSync(getPrismaClient(), auth.principal);
    const failed = outcomes.filter((outcome) => outcome.error).length;
    const ok = failed === 0;
    logJobFinished("niho-app-sync", ok, startedAt, { wallets: outcomes.length, failed });
    return Response.json({ ok, outcomes }, { headers });
  } catch {
    logJobFinished("niho-app-sync", false, startedAt);
    return Response.json({ ok: false, error: "同期を完了できませんでした" }, { headers });
  }
}

export const GET = methodNotAllowed;
