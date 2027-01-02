import { describe, expect, it, vi } from "vitest";
import {
  captureCashPlanMonthStart,
  freezeBudget,
  loadCashPlan,
  loadFrozenBudget,
  previewBudget,
  saveCashPlanLine,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("frozen budgets", () => {
  it("retains the reviewed version when the plan changes, without changing the ledger", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
    const rollback = new Error("Rollback the fictional budget");
    const options = { actor: "tester@example.com" };
    try {
      await expect(
        testPrisma().$transaction(async (tx) => {
          const input = {
            kind: "sale" as const,
            name: "架空の売上",
            direction: "in" as const,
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
          };
          const booked = await tx.journalEntry.count();
          const id = await saveCashPlanLine(tx, null, input, options);
          const preview = await previewBudget(tx, 1);
          await freezeBudget(tx, 1, preview.signature, options);
          await freezeBudget(tx, 1, preview.signature, options);
          const year = await tx.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
          const before = await loadFrozenBudget(tx, year.id);
          expect(before.length).toBeGreaterThan(0);
          await saveCashPlanLine(tx, id, { ...input, amount: "120000" }, options);
          expect(await loadFrozenBudget(tx, year.id)).toEqual(before);
          await expect(freezeBudget(tx, 1, preview.signature, options)).rejects.toThrow(
            "計画が更新されました",
          );
          expect(await tx.cashPlanVersion.count({ where: { kind: "budget", key: year.id } })).toBe(
            1,
          );
          expect(await tx.journalEntry.count()).toBe(booked);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps no budget or month start while the premium rates are not set", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T00:00:00Z"));
    const rollback = new Error("Rollback the fictional plan");
    try {
      await expect(
        testPrisma().$transaction(async (tx) => {
          await tx.payrollSettings.update({
            where: { id: 1 },
            data: { kenpoPrefecture: null, employmentInsuranceBusiness: null },
          });
          await saveCashPlanLine(
            tx,
            null,
            {
              kind: "hire",
              name: "架空の採用",
              direction: "out",
              amount: "300000",
              startMonth: "2027-01",
              endMonth: null,
              growthYen: "0",
              growthBps: 0,
              timing: 0,
              accountId: null,
              partnerId: null,
              segmentId: null,
              counterparty: null,
              insured: true,
            },
            { actor: "tester@example.com", payrollDetail: true },
          );
          expect((await loadCashPlan(tx)).insuranceSettingsMissing).toBe(true);
          await expect(previewBudget(tx, 1)).rejects.toThrow("給与の設定");
          expect(await captureCashPlanMonthStart(tx, new Date("2026-12-31T14:55:00Z"))).toBe(false);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      vi.useRealTimers();
    }
  });
});
