import { features } from "@/features";
import { evidenceStagingJob } from "@/lib/jobs/evidence-staging";
import { runJob } from "@/lib/jobs/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return runJob(request, "evidence-staging", (context) =>
    evidenceStagingJob(
      context,
      features.some((feature) => feature.bookSetup),
    ),
  );
}
