import type { Db } from "./audit";

/** Atomically claims a job's slot; concurrent ticks and duplicate calls can only win once. */
export async function claimScheduledJobSlot(
  db: Db,
  jobName: string,
  slotAt: Date,
): Promise<boolean> {
  if (!/^[a-z][a-z0-9-]{0,63}$/u.test(jobName) || !Number.isFinite(slotAt.getTime())) {
    throw new Error("Invalid scheduled job slot");
  }
  const claimed = await db.$queryRaw<{ job_name: string }[]>`
    INSERT INTO "scheduled_job_slot" ("job_name", "last_slot_at", "updated_at")
    VALUES (${jobName}, ${slotAt}, now())
    ON CONFLICT ("job_name") DO UPDATE
      SET "last_slot_at" = EXCLUDED."last_slot_at", "updated_at" = now()
      WHERE "scheduled_job_slot"."last_slot_at" < EXCLUDED."last_slot_at"
    RETURNING "job_name"`;
  return claimed.length === 1;
}
