import { verifyJobRequest } from "@/lib/jobs/auth";
import { isJobsService, logJobFinished, notOnThisService } from "@/lib/jobs/run";
import { runScheduledTick } from "@/lib/jobs/tick";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

export async function POST(request: Request): Promise<Response> {
  const startedAt = new Date();
  if (!isJobsService()) return notOnThisService();
  try {
    const auth = await verifyJobRequest(request);
    if (!auth.ok) {
      logJobFinished("tick", false, startedAt, { status: auth.status, error: auth.reason });
      return Response.json(
        { ok: false, job: "tick", error: auth.reason },
        { status: auth.status, headers: { "cache-control": "no-store" } },
      );
    }
    return runScheduledTick(auth.principal, startedAt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logJobFinished("tick", false, startedAt, { error: message });
    return Response.json(
      { ok: false, job: "tick", error: message },
      { status: 500, headers: { "cache-control": "no-store" } },
    );
  }
}
