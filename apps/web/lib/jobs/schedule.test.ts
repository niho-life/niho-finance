import { describe, expect, it } from "vitest";
import {
  dueScheduledJobs,
  loadJobScheduleInventory,
  scheduledJobs,
  scheduledSlotAt,
} from "./schedule";

describe("Cloud Scheduler tick の JST 枠", () => {
  const inventory = loadJobScheduleInventory();
  const jobs = scheduledJobs(inventory);
  // The reduced inventories omit these jobs. Keep testing the same JST slots there.
  const daily = jobs.find((job) => job.route === "niho-app-sync") ?? {
    route: "daily",
    trigger: "tick" as const,
    schedulerName: "daily",
    cronJst: "0 6 * * *",
  };

  it("5 分枠の境目を JST で丸める", () => {
    const notifications = jobs.find((job) => job.route === "notifications");
    if (!notifications) throw new Error("missing notifications schedule");
    expect(
      scheduledSlotAt(notifications, new Date("2026-12-15T18:14:59.000Z"))?.toISOString(),
    ).toBe("2026-12-15T18:10:00.000Z");
    expect(
      scheduledSlotAt(notifications, new Date("2026-12-15T18:15:00.000Z"))?.toISOString(),
    ).toBe("2026-12-15T18:15:00.000Z");
  });

  it("JST の日付が変わる枠と遅れた日次呼び出しを扱う", () => {
    const notifications = jobs.find((job) => job.route === "notifications");
    if (!notifications) throw new Error("missing scheduled job");
    expect(
      scheduledSlotAt(notifications, new Date("2026-12-31T15:01:00.000Z"))?.toISOString(),
    ).toBe("2026-12-31T15:00:00.000Z");
    const firstTick = scheduledSlotAt(daily, new Date("2026-12-31T21:02:00.000Z"));
    const delayedTick = scheduledSlotAt(daily, new Date("2026-12-31T21:17:00.000Z"));
    expect(firstTick?.toISOString()).toBe("2026-12-31T21:00:00.000Z");
    expect(delayedTick?.toISOString()).toEqual(firstTick?.toISOString());
  });

  it("日次の予定時刻より前は待ち、月次は翌日の tick で遅れを取り戻す", () => {
    const registry = jobs.find((job) => job.route === "registry-check") ?? {
      ...daily,
      cronJst: "35 6 1 * *",
    };
    expect(scheduledSlotAt(daily, new Date("2026-12-31T20:59:00.000Z"))).toBeNull();
    expect(scheduledSlotAt(registry, new Date("2027-01-01T21:40:00.000Z"))?.toISOString()).toBe(
      "2026-12-31T21:35:00.000Z",
    );
    expect(scheduledSlotAt(registry, new Date("2027-01-02T21:40:00.000Z"))?.toISOString()).toBe(
      "2026-12-31T21:35:00.000Z",
    );
  });

  it("5 分枠ごとのジョブを inventory の順序で返す", () => {
    const fiveMinuteJobs = jobs.filter((job) => job.cronJst === "*/5 * * * *");
    const due = dueScheduledJobs(new Date("2026-12-15T18:15:00.000Z"), fiveMinuteJobs);
    const expected = [
      "document-mail",
      "evidence-mail",
      "evidence-staging",
      "invoice-pdfs",
      "notifications",
      "webhooks",
    ];
    const included = new Set(inventory.map(({ route }) => route));
    expect(due.map(({ job }) => job.route)).toEqual(
      expected.filter((route) => included.has(route)),
    );
  });
});
