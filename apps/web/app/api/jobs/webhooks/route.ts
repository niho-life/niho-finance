import { webhooksJob } from "@/lib/jobs/webhooks";
import { runJob } from "@/lib/jobs/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return runJob(request, "webhooks", webhooksJob);
}
