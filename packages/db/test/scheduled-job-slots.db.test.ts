import { describe, expect, it } from "vitest";
import { claimScheduledJobSlot } from "../src/scheduled-job-slots";
import { newId } from "../src/ids";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("scheduled job slots", () => {
  it("claims each time slot once and advances monotonically", async () => {
    const db = testPrisma();
    const route = `slot-test-${newId().toLowerCase()}`;
    const first = new Date("2026-12-16T18:10:00.000Z");
    const next = new Date("2026-12-16T18:15:00.000Z");
    const earlier = new Date("2026-12-16T18:05:00.000Z");

    try {
      const concurrent = await Promise.all(
        Array.from({ length: 8 }, () => claimScheduledJobSlot(db, route, first)),
      );
      expect(concurrent.filter(Boolean)).toHaveLength(1);
      await expect(claimScheduledJobSlot(db, route, first)).resolves.toBe(false);
      await expect(claimScheduledJobSlot(db, route, earlier)).resolves.toBe(false);
      await expect(claimScheduledJobSlot(db, route, next)).resolves.toBe(true);
      expect(await db.scheduledJobSlot.findUnique({ where: { jobName: route } })).toMatchObject({
        jobName: route,
        lastSlotAt: next,
      });
    } finally {
      await db.scheduledJobSlot.deleteMany({ where: { jobName: route } });
    }
  });
});
