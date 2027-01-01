import {
  claimScheduledJobSlot,
  getPrismaClient,
  settleAfterImport,
  syncAllBankWallets,
  syncAllStripeWallets,
  todayInJapan,
} from "@niho-finance/db";
import { runAllNihoAppSync } from "@/lib/niho-app/sync";
import { getNtaLookup } from "@/lib/reader/config";
import { importEvidenceMailInbox } from "@/lib/evidence-mail/inbox";
import { appEnv } from "../env";
import { createRegistryCheckJob } from "../registry/job";
import { backupExportJob } from "./backup-export";
import { bankSyncFinished, handleBankSyncJob, type BankSyncJobBody } from "./bank-sync";
import { calendarNotifyJob } from "./calendar-notify";
import { scheduledDocumentMailJob } from "./document-mail";
import { evidenceStagingJob } from "./evidence-staging";
import { integrationResponsesJob } from "./integration-responses";
import { notificationsJob } from "./notify";
import { logJobFinished, type JobContext, type JobSummary } from "./run";
import { stripeSyncFinished } from "./stripe-sync-result";
import { handleStripeSyncJob, type StripeSyncJobBody } from "./stripe-sync";
import { dueScheduledJobs, loadJobScheduleInventory, scheduledJobs } from "./schedule";
import { runDueScheduledJobs, type ScheduledExecution } from "./scheduled-runner";

const JOB_LOG_NAMES: Record<string, string> = {
  backup: "backup-export",
  "bank-sync": "bank-sync",
  calendar: "calendar-notify",
  "document-mail": "document-mail",
  "evidence-mail": "evidence-mail",
  "evidence-staging": "evidence-staging",
  "integration-responses": "integration-responses",
  "niho-app-sync": "niho-app-sync",
  notifications: "notifications",
  "registry-check": "registry-check",
  "stripe-sync": "stripe-sync",
};

const NO_STORE = { "cache-control": "no-store" } as const;

async function runHandler(
  route: string,
  context: JobContext,
  principal: string,
): Promise<JobSummary> {
  switch (route) {
    case "backup":
      return backupExportJob(context);
    case "calendar":
      return calendarNotifyJob(context);
    case "document-mail":
      return scheduledDocumentMailJob(context);
    case "evidence-mail":
      return importEvidenceMailInbox(context);
    case "evidence-staging":
      return evidenceStagingJob(context);
    case "integration-responses":
      return integrationResponsesJob(context);
    case "notifications":
      return notificationsJob(context);
    case "bank-sync": {
      const response = await handleBankSyncJob(
        new Request("https://jobs.internal/api/jobs/bank-sync", { method: "POST" }),
        {
          verify: () => Promise.resolve({ ok: true, principal }),
          sync: (actor) =>
            syncAllBankWallets(context.prisma, {
              actor,
              now: context.startedAt,
              afterImport: settleAfterImport,
            }),
        },
      );
      const result = bankSyncFinished(response.status, (await response.json()) as BankSyncJobBody);
      return { ok: result.ok, ...result.fields };
    }
    case "stripe-sync": {
      const response = await handleStripeSyncJob(
        new Request("https://jobs.internal/api/jobs/stripe-sync", { method: "POST" }),
        {
          verify: () => Promise.resolve({ ok: true, principal }),
          sync: (actor) =>
            syncAllStripeWallets(context.prisma, {
              actor,
              now: context.startedAt,
              afterImport: settleAfterImport,
            }),
        },
      );
      const result = stripeSyncFinished(
        response.status,
        (await response.json()) as StripeSyncJobBody,
      );
      return { ok: result.ok, ...result.fields };
    }
    case "niho-app-sync": {
      try {
        const outcomes = await runAllNihoAppSync(context.prisma, principal);
        const failed = outcomes.filter((outcome) => outcome.error).length;
        return { ok: failed === 0, wallets: outcomes.length, failed };
      } catch {
        return { ok: false, error: "同期を完了できませんでした" };
      }
    }
    case "registry-check": {
      const lookup = getNtaLookup();
      if (!lookup) return { skipped: true };
      return createRegistryCheckJob({ lookup: () => lookup })(context);
    }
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
    if (!JOB_LOG_NAMES[job.route]) throw new Error(`Unknown scheduled job route: ${job.route}`);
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
  const lookup = getNtaLookup();
  const enabled = scheduledJobs(inventory).filter(
    (job) =>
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
