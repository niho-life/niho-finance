import { describe, expect, it } from "vitest";
import { runDueScheduledJobs } from "./scheduled-runner";
import type { JobSchedule } from "./schedule";

const jobs: JobSchedule[] = [
  { route: "first", trigger: "tick", schedulerName: "niho-finance-first", cronJst: "*/5 * * * *" },
  {
    route: "second",
    trigger: "tick",
    schedulerName: "niho-finance-second",
    cronJst: "*/5 * * * *",
  },
];

describe("tick の順次実行", () => {
  it("同じ枠を一度だけ取得し、1 件が失敗しても後続を実行する", async () => {
    const claimed = new Set<string>();
    const executed: string[] = [];
    const now = new Date("2026-12-15T18:15:00.000Z");
    const dependencies = {
      claim: (route: string, slotAt: Date) => {
        const key = `${route}:${slotAt.toISOString()}`;
        if (claimed.has(key)) return Promise.resolve(false);
        claimed.add(key);
        return Promise.resolve(true);
      },
      execute: (job: JobSchedule) => {
        executed.push(job.route);
        if (job.route === "first") return Promise.reject(new Error("failed"));
        return Promise.resolve({ ok: true as const, summary: { sent: 2 } });
      },
    };

    const first = await runDueScheduledJobs(now, jobs, dependencies);
    expect(first).toMatchObject({ ran: 2, failed: 1, skipped: 0 });
    expect(executed).toEqual(["first", "second"]);

    const duplicate = await runDueScheduledJobs(now, jobs, dependencies);
    expect(duplicate).toMatchObject({ ran: 0, failed: 0, skipped: 2 });
    expect(executed).toEqual(["first", "second"]);
  });

  it("設定されていない任意ジョブは枠を消費しない", async () => {
    const attempted: string[] = [];
    const result = await runDueScheduledJobs(new Date("2026-12-15T18:15:00.000Z"), jobs, {
      enabled: (job) => job.route !== "first",
      claim: (route) => {
        attempted.push(route);
        return Promise.resolve(true);
      },
      execute: () => Promise.resolve({ ok: true }),
    });
    expect(attempted).toEqual(["second"]);
    expect(result).toMatchObject({ ran: 1, failed: 0, skipped: 1 });
  });
});
