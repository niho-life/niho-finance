import { describe, expect, it } from "vitest";
import { loadSegmentAllocation, saveSegmentAllocation } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("fixed segment cost ratios", () => {
  it("records a balanced set of shares once and leaves the journal alone", async () => {
    const rollback = new Error("Rollback the fictional ratios");
    await expect(
      testPrisma().$transaction(async (tx) => {
        const year = await tx.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
        const platform = await tx.segment.findUniqueOrThrow({ where: { code: "platform" } });
        const contract = await tx.segment.findUniqueOrThrow({ where: { code: "contract" } });
        const actor = { actor: "tester@example.com" };
        const booked = await tx.journalEntry.count();
        await expect(
          saveSegmentAllocation(tx, year.id, { [platform.id]: 5_000 }, actor),
        ).rejects.toThrow("100%");
        const weights = { [platform.id]: 6_000, [contract.id]: 4_000 };
        await saveSegmentAllocation(tx, year.id, weights, actor);
        await saveSegmentAllocation(tx, year.id, weights, actor);
        expect(await loadSegmentAllocation(tx, year.id)).toEqual(weights);
        expect(await tx.auditLog.count({ where: { action: "segment_allocation.save" } })).toBe(1);
        expect(await tx.journalEntry.count()).toBe(booked);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
