import { eraseChanges, eraseIntegrationResponses } from "@niho-finance/db";
import type { JobContext, JobSummary } from "./run";

/** integration-responses (daily; 27-platform §5.3 and §6): the answers and changes of the API older than 30 days. */
export async function integrationResponsesJob({
  prisma,
  startedAt,
}: JobContext): Promise<JobSummary> {
  return {
    erased: await eraseIntegrationResponses(prisma, startedAt),
    changes: await eraseChanges(prisma, startedAt),
    aiTokens: (await prisma.aiToken.deleteMany({ where: { expiresAt: { lte: startedAt } } })).count,
  };
}
