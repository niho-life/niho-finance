import { describe, expect, it, vi } from "vitest";
import {
  CASH_PLAN_TRANSFER_COLUMNS,
  cashPlanTransferRows,
  closeFiscalYearThrough,
  importCashPlanLines,
  loadCashPlan,
  previewCashPlanImport,
  saveCashPlanLine,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("cash plan persistence", () => {
  it("round-trips manual lines, snapshots closed months and leaves the ledger intact", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
    const rollback = new Error("Rollback the fictional cash plan");
    const options = { actor: "tester@example.com" };
    try {
      const db = testPrisma();
      await expect(
        db.$transaction(async (tx) => {
          const booked = await tx.journalEntry.count();
          await saveCashPlanLine(
            tx,
            null,
            {
              kind: "sale",
              name: "架空の売上予定",
              direction: "in",
              amount: "100000",
              startMonth: "2026-12",
              endMonth: null,
              growthYen: "0",
              growthBps: 0,
              timing: 0,
              accountId: null,
              partnerId: null,
              segmentId: null,
              counterparty: null,
              insured: false,
            },
            options,
          );
          const first = await loadCashPlan(tx);
          const copied = [[...CASH_PLAN_TRANSFER_COLUMNS], ...cashPlanTransferRows(first)]
            .map((line) => line.join("\t"))
            .join("\n");
          const same = await previewCashPlanImport(tx, copied);
          expect(same).toMatchObject({ add: 0, update: 0 });
          const changed = copied.replace("100000", "110000");
          expect(await previewCashPlanImport(tx, changed)).toMatchObject({ add: 0, update: 1 });
          await importCashPlanLines(tx, changed, same.revision, options);
          await expect(importCashPlanLines(tx, changed, same.revision, options)).rejects.toThrow(
            "計画が更新されました",
          );

          const year = await tx.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
          await closeFiscalYearThrough(tx, year.id, { lockedThrough: "2026-12-31" }, options);
          const recorded = await tx.cashPlanVersion.findFirstOrThrow({
            where: { kind: "close", key: "2026-12" },
          });
          expect(recorded.values).toHaveProperty("closing");
          const closed = await loadCashPlan(tx, "2027-01-01");
          expect(closed.view.columns[0]).toMatchObject({ key: "2026-12", actual: true });
          expect(closed.view.columns[0]?.difference).not.toBeNull();
          expect(await tx.journalEntry.count()).toBe(booked);
          expect(await tx.auditLog.count({ where: { action: { startsWith: "cash_plan" } } })).toBe(
            3,
          );
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      vi.useRealTimers();
    }
  });
});
