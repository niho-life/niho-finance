import { settleStagedPhotos } from "@/lib/documents/staging";
import { timestampConfig } from "@/lib/timestamp/config";
import { requestWaitingTimestamps } from "@/lib/timestamp/request";
import { JOB_ACTOR, type JobContext, type JobSummary } from "./run";

/**
 * evidence-staging (every 5 minutes; 13-documents §4.2, docs/ops/deploy.md §6). While
 * タイムスタンプ is on (§4.3), the kept photos are sent to the service afterwards.
 */
export async function evidenceStagingJob(
  { prisma }: JobContext,
  withTimestamps = true,
): Promise<JobSummary> {
  const staged = await settleStagedPhotos(prisma);
  const config = withTimestamps ? timestampConfig() : null;
  if (!config) return staged;
  const timestamps = await requestWaitingTimestamps(prisma, { config, actor: JOB_ACTOR });
  return {
    ...staged,
    timestampsSent: timestamps.sent,
    timestampsFailed: timestamps.failed,
    ...(timestamps.failed ? { ok: false, error: "タイムスタンプの依頼を送れませんでした" } : {}),
  };
}
