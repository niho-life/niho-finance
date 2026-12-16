import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type JobTrigger =
  "scheduler" | "tick" | "evidence-mail" | "activation-pending" | "task" | "manual";

export interface JobSchedule {
  route: string;
  trigger: JobTrigger;
  schedulerName: string;
  cronJst: string;
}

export interface DueJobSlot {
  job: JobSchedule;
  slotAt: Date;
}

const HEADER = "route\ttrigger\tscheduler_name\tcron_jst";
const SCHEDULED_TRIGGERS = new Set<JobTrigger>(["tick", "evidence-mail", "activation-pending"]);

function cronParts(cron: string): [string, string, string, string, string] {
  const parts = cron.split(" ");
  if (parts.length !== 5) throw new Error(`Invalid job cron: ${cron}`);
  const [minute, hour, day, month, weekday] = parts;
  if (!minute || !hour || !day || !month || !weekday) {
    throw new Error(`Invalid job cron: ${cron}`);
  }
  if (weekday !== "*") throw new Error(`Unsupported job cron: ${cron}`);
  if (minute !== "*/5" && (!/^\d{1,2}$/u.test(minute) || Number(minute) > 59)) {
    throw new Error(`Unsupported job cron: ${cron}`);
  }
  if (hour === "*" && minute !== "*/5") {
    throw new Error(`Unsupported job cron: ${cron}`);
  }
  if (hour !== "*" && (!/^\d{1,2}$/u.test(hour) || Number(hour) > 23)) {
    throw new Error(`Unsupported job cron: ${cron}`);
  }
  if (day !== "*" && (!/^\d{1,2}$/u.test(day) || Number(day) < 1 || Number(day) > 31)) {
    throw new Error(`Unsupported job cron: ${cron}`);
  }
  if (month !== "*" && (!/^\d{1,2}$/u.test(month) || Number(month) < 1 || Number(month) > 12)) {
    throw new Error(`Unsupported job cron: ${cron}`);
  }
  if (minute === "*/5" && (hour !== "*" || day !== "*" || month !== "*")) {
    throw new Error(`Unsupported job cron: ${cron}`);
  }
  return [minute, hour, day, month, weekday];
}

export function parseJobScheduleTsv(contents: string): JobSchedule[] {
  const lines = contents.trim().split(/\r?\n/u);
  if (lines.shift() !== HEADER) throw new Error("Invalid job schedule inventory header");
  const rows = lines.map((line) => {
    const fields = line.split("\t");
    if (fields.length !== 4) throw new Error(`Invalid job schedule row: ${line}`);
    const [route, trigger, schedulerName, cronJst] = fields;
    if (!route || !trigger || !schedulerName || !cronJst) {
      throw new Error(`Incomplete job schedule row: ${line}`);
    }
    if (
      !["scheduler", "tick", "evidence-mail", "activation-pending", "task", "manual"].includes(
        trigger,
      )
    ) {
      throw new Error(`Invalid job trigger: ${trigger}`);
    }
    if (trigger === "manual" || trigger === "task") {
      if (schedulerName !== "-" || cronJst !== "-") {
        throw new Error(`Manual and task jobs do not have a cron: ${route}`);
      }
    } else {
      if (!/^niho-finance-[a-z0-9-]+$/u.test(schedulerName)) {
        throw new Error(`Invalid scheduler name: ${schedulerName}`);
      }
      cronParts(cronJst);
    }
    return { route, trigger: trigger as JobTrigger, schedulerName, cronJst };
  });
  if (new Set(rows.map(({ route }) => route)).size !== rows.length) {
    throw new Error("Duplicate job route in schedule inventory");
  }
  if (
    new Set(rows.map(({ schedulerName }) => schedulerName).filter((name) => name !== "-")).size !==
    rows.filter(({ schedulerName }) => schedulerName !== "-").length
  ) {
    throw new Error("Duplicate Scheduler name in schedule inventory");
  }
  if (rows.filter(({ trigger }) => trigger === "scheduler").length !== 1) {
    throw new Error("The schedule inventory must contain exactly one Scheduler job");
  }
  return rows;
}

function inventoryPath(): string {
  const candidates = [
    path.resolve(process.cwd(), "ops/job-schedules.tsv"),
    path.resolve(process.cwd(), "../../ops/job-schedules.tsv"),
    fileURLToPath(new URL("../../../../ops/job-schedules.tsv", import.meta.url)),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("ops/job-schedules.tsv is missing");
  return found;
}

export function loadJobScheduleInventory(): JobSchedule[] {
  return parseJobScheduleTsv(readFileSync(inventoryPath(), "utf8"));
}

export function scheduledJobs(inventory = loadJobScheduleInventory()): JobSchedule[] {
  return inventory.filter((job) => SCHEDULED_TRIGGERS.has(job.trigger));
}

function jstNow(now: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
  };
}

function dateAtJst(
  parts: { year: number; month: number; day: number },
  hour: number,
  minute: number,
) {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, hour - 9, minute));
}

/** Returns the most recent due JST slot; daily and monthly jobs catch up after a delayed tick. */
export function scheduledSlotAt(job: JobSchedule, now: Date): Date | null {
  const [minutePart, hourPart, dayPart, monthPart] = cronParts(job.cronJst);
  const current = jstNow(now);
  if (minutePart === "*/5") {
    return dateAtJst(current, current.hour, Math.floor(current.minute / 5) * 5);
  }

  const scheduledMinute = Number(minutePart);
  const scheduledHour = Number(hourPart);
  const scheduledDay = dayPart === "*" ? current.day : Number(dayPart);
  const scheduledMonth = monthPart === "*" ? current.month : Number(monthPart);
  if (current.month !== scheduledMonth || current.day < scheduledDay) return null;
  if (scheduledDay > new Date(Date.UTC(current.year, current.month, 0)).getUTCDate()) return null;
  if (
    current.day === scheduledDay &&
    current.hour * 60 + current.minute < scheduledHour * 60 + scheduledMinute
  ) {
    return null;
  }
  return dateAtJst(
    { ...current, day: scheduledDay, month: scheduledMonth },
    scheduledHour,
    scheduledMinute,
  );
}

export function dueScheduledJobs(
  now: Date,
  jobs: readonly JobSchedule[] = scheduledJobs(),
): DueJobSlot[] {
  return jobs.flatMap((job) => {
    const slotAt = scheduledSlotAt(job, now);
    return slotAt ? [{ job, slotAt }] : [];
  });
}
