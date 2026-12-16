import { dueScheduledJobs, type JobSchedule } from "./schedule";

export type ScheduledExecution =
  | { ok: true; summary?: Record<string, unknown> }
  | { ok: false; error: string; summary?: Record<string, unknown> };

export type ScheduledJobResult = {
  route: string;
  slotAt: string;
  state: "disabled" | "already-run" | "failed" | "finished";
  ok?: boolean;
  error?: string;
  summary?: Record<string, unknown>;
};

export interface ScheduledRunnerDependencies {
  claim: (route: string, slotAt: Date) => Promise<boolean>;
  execute: (job: JobSchedule, slotAt: Date) => Promise<ScheduledExecution>;
  enabled?: (job: JobSchedule) => boolean;
}

/** Claims due slots one at a time and continues after a job's own failure. */
export async function runDueScheduledJobs(
  now: Date,
  jobs: readonly JobSchedule[],
  dependencies: ScheduledRunnerDependencies,
): Promise<{ jobs: ScheduledJobResult[]; failed: number; ran: number; skipped: number }> {
  const results: ScheduledJobResult[] = [];
  let failed = 0;
  let ran = 0;
  let skipped = 0;

  for (const { job, slotAt } of dueScheduledJobs(now, jobs)) {
    const slot = slotAt.toISOString();
    if (dependencies.enabled && !dependencies.enabled(job)) {
      skipped += 1;
      results.push({ route: job.route, slotAt: slot, state: "disabled" });
      continue;
    }

    let claimed: boolean;
    try {
      claimed = await dependencies.claim(job.route, slotAt);
    } catch (error) {
      failed += 1;
      results.push({
        route: job.route,
        slotAt: slot,
        state: "failed",
        error: error instanceof Error ? error.message : "ジョブ枠を確保できませんでした",
      });
      continue;
    }
    if (!claimed) {
      skipped += 1;
      results.push({ route: job.route, slotAt: slot, state: "already-run" });
      continue;
    }

    ran += 1;
    try {
      const execution = await dependencies.execute(job, slotAt);
      if (execution.ok) {
        results.push({
          route: job.route,
          slotAt: slot,
          state: "finished",
          ok: true,
          ...(execution.summary ? { summary: execution.summary } : {}),
        });
      } else {
        failed += 1;
        results.push({
          route: job.route,
          slotAt: slot,
          state: "finished",
          ok: false,
          error: execution.error,
          ...(execution.summary ? { summary: execution.summary } : {}),
        });
      }
    } catch (error) {
      failed += 1;
      results.push({
        route: job.route,
        slotAt: slot,
        state: "finished",
        ok: false,
        error: error instanceof Error ? error.message : "ジョブに失敗しました",
      });
    }
  }

  return { jobs: results, failed, ran, skipped };
}
