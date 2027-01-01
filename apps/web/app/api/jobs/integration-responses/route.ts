import { integrationResponsesJob } from "@/lib/jobs/integration-responses";
import { runJob } from "@/lib/jobs/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return runJob(request, "integration-responses", integrationResponsesJob);
}
