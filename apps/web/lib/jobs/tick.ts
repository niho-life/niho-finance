import {
  hasWebhooks,
  claimScheduledJobSlot,
  getPrismaClient,
  todayInJapan,
} from "@niho-finance/db";
import { appEnv } from "../env";
import { backupExportJob } from "./backup-export";
import { integrationResponsesJob } from "./integration-responses";
import { notificationsJob } from "./notify";
import { logJobFinished, type JobContext, type JobSummary } from "./run";
import { dueScheduledJobs, loadJobScheduleInventory, scheduledJobs } from "./schedule";
import { runDueScheduledJobs, type ScheduledExecution } from "./scheduled-runner";
import { externalApi } from "@/features/external-api";
import { features } from "@/features";

const JOB_LOG_NAMES: Record<string, string> = {
  backup: "backup-export",
  "bank-sync": "bank-sync",
  calendar: "calendar-notify",
  "document-mail": "document-mail",
  "evidence-mail": "evidence-mail",
  "evidence-staging": "evidence-staging",
  "integration-responses": "integration-responses",
  "invoice-pdfs": "invoice-pdfs",
  notifications: "notifications",
  "registry-check": "registry-check",
  "stripe-sync": "stripe-sync",
  webhooks: "webhooks",
};

/** Every build runs these. The rest come from the features it has. */
const FOUNDATION_JOBS = ["backup", "integration-responses", "notifications", "webhooks"];

const NO_STORE = { "cache-control": "no-store" } as const;

async function runHandler(
  route: string,
  context: JobContext,
  principal: string,
): Promise<JobSummary> {
  // The full version's books handler also covers timestamps.
  const books = features.find((feature) => feature.bookSetup);
  for (const feature of [books, ...features.filter((feature) => feature !== books), externalApi]) {
    if (!feature) continue;
    const result = await feature.runHandler?.(route, context, principal);
    if (result) return result;
  }
  switch (route) {
    case "backup":
      return backupExportJob(context, features.find((feature) => feature.backupBook)?.backupBook);
    case "integration-responses":
      return integrationResponsesJob(context);
    case "notifications":
      return notificationsJob(context);
    default:
      throw new Error(`Unknown scheduled job route: ${route}`);
  }
}

async function executeScheduledJob(
  job: { route: string },
  slotAt: Date,
  principal: string,
): Promise<ScheduledExecution> {
  const startedAt = new Date();
  const jobName = JOB_LOG_NAMES[job.route] ?? job.route;
  try {
    if (!JOB_LOG_NAMES[job.route] && !features.some((feature) => feature.jobs?.includes(job.route)))
      throw new Error(`Unknown scheduled job route: ${job.route}`);
    const context: JobContext = {
      prisma: getPrismaClient(),
      today: todayInJapan(startedAt),
      startedAt,
    };
    const summary = await runHandler(job.route, context, principal);
    const { ok: summaryOk, ...fields } = summary as JobSummary & { ok?: unknown };
    const ok = summaryOk !== false;
    logJobFinished(jobName, ok, startedAt, { slotAt: slotAt.toISOString(), ...fields });
    const resultSummary = Object.keys(fields).length ? { summary: fields } : {};
    if (ok) return { ok: true, ...resultSummary };
    return {
      ok: false,
      error: typeof fields.error === "string" ? fields.error : "ジョブに失敗しました",
      ...resultSummary,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logJobFinished(jobName, false, startedAt, { slotAt: slotAt.toISOString(), error: message });
    return { ok: false, error: message };
  }
}

export async function runScheduledTick(
  principal: string,
  startedAt = new Date(),
): Promise<Response> {
  const env = appEnv();
  const inventory = loadJobScheduleInventory();
  const lookup = features.find((feature) => feature.getNtaLookup)?.getNtaLookup?.();
  const webhooks = await hasWebhooks(getPrismaClient()).catch(() => true);
  const enabled = scheduledJobs(inventory).filter(
    (job) =>
      (job.route !== "webhooks" || webhooks) &&
      (FOUNDATION_JOBS.includes(job.route) ||
        features.some((feature) => feature.jobs?.includes(job.route))) &&
      (job.trigger !== "evidence-mail" || Boolean(env.NIHO_FINANCE_EVIDENCE_MAIL_URL)) &&
      (job.route !== "registry-check" || Boolean(lookup)),
  );
  const due = dueScheduledJobs(startedAt, enabled);
  const results = await runDueScheduledJobs(startedAt, enabled, {
    claim: (route, slotAt) => claimScheduledJobSlot(getPrismaClient(), route, slotAt),
    execute: (job, slotAt) => executeScheduledJob(job, slotAt, principal),
  });
  for (const result of results.jobs) {
    const jobName = JOB_LOG_NAMES[result.route];
    if (result.state === "failed" && jobName) {
      logJobFinished(jobName, false, startedAt, {
        slotAt: result.slotAt,
        error: result.error ?? "ジョブ枠を確保できませんでした",
      });
    }
  }
  const ok = results.failed === 0;
  logJobFinished("tick", ok, startedAt, {
    due: due.length,
    ran: results.ran,
    skipped: results.skipped,
    failed: results.failed,
  });
  return Response.json({ ok, ...results }, { headers: NO_STORE });
}
