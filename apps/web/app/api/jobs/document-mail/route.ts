import { scheduledDocumentMailJob } from "@/lib/jobs/document-mail";
import { runJob } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return runJob(request, "document-mail", scheduledDocumentMailJob);
}
