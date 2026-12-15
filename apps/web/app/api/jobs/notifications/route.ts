import { notificationsJob } from "@/lib/jobs/notify";
import { runJob } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return runJob(request, "notifications", notificationsJob);
}
