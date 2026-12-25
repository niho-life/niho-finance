import { settleStagedPhotos } from "@/lib/documents/staging";
import type { JobContext, JobSummary } from "./run";

/** evidence-staging (every 5 minutes; 13-documents §4.2, docs/ops/deploy.md §6). */
export async function evidenceStagingJob({ prisma }: JobContext): Promise<JobSummary> {
  return settleStagedPhotos(prisma);
}
