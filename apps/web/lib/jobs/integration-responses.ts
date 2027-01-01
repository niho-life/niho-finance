import { eraseIntegrationResponses } from "@niho-finance/db";
import type { JobContext, JobSummary } from "./run";

/** integration-responses (daily; 27-platform §5.3): the answers of the API older than 30 days. */
export async function integrationResponsesJob({
  prisma,
  startedAt,
}: JobContext): Promise<JobSummary> {
  return { erased: await eraseIntegrationResponses(prisma, startedAt) };
}
