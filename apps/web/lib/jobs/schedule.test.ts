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
    const nihoApp = jobs.find((job) => job.route === "niho-app-sync");
    if (!notifications || !nihoApp) throw new Error("missing scheduled job");
    expect(
      scheduledSlotAt(notifications, new Date("2026-12-31T15:01:00.000Z"))?.toISOString(),
    ).toBe("2026-12-31T15:00:00.000Z");
    const firstTick = scheduledSlotAt(nihoApp, new Date("2026-12-31T21:02:00.000Z"));
    const delayedTick = scheduledSlotAt(nihoApp, new Date("2026-12-31T21:17:00.000Z"));
    expect(firstTick?.toISOString()).toBe("2026-12-31T21:00:00.000Z");
    expect(delayedTick?.toISOString()).toEqual(firstTick?.toISOString());
  });

  it("日次の予定時刻より前は待ち、月次は翌日の tick で遅れを取り戻す", () => {
    const nihoApp = jobs.find((job) => job.route === "niho-app-sync");
    const registry = jobs.find((job) => job.route === "registry-check");
    if (!nihoApp || !registry) throw new Error("missing schedule");
    expect(scheduledSlotAt(nihoApp, new Date("2026-12-31T20:59:00.000Z"))).toBeNull();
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
    expect(due.map(({ job }) => job.route)).toEqual([
      "document-mail",
      "evidence-mail",
      "evidence-staging",
      "invoice-pdfs",
      "notifications",
      "webhooks",
    ]);
  });
});
