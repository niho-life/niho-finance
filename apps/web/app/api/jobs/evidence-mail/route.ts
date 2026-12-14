import { importEvidenceMailInbox } from "@/lib/evidence-mail/inbox";
import { runJob } from "@/lib/jobs/run";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  return runJob(request, "evidence-mail", importEvidenceMailInbox);
}
