import { describe, expect, it, vi } from "vitest";
import {
  CASH_PLAN_TRANSFER_COLUMNS,
  cashPlanTransferRows,
  closeFiscalYearThrough,
  createEmployee,
  importCashPlanLines,
  loadCashPlan,
  previewCashPlanImport,
  saveCashPlanLine,
  savePayrollAllowance,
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
          const { employee } = await createEmployee(
            tx,
            {
              name: "架空の従業員",
              birthDate: "1995-06-20",
              kind: "employee",
              basePay: 300_000n,
              commuteAllowance: 10_000n,
              socialInsured: true,
              insuredFrom: "2026-04-01",
              healthSmr: 320_000n,
              pensionSmr: 320_000n,
              employmentInsured: true,
              taxColumn: "kou",
              dependents: 0,
              residentTax: 10_000n,
            },
            { ...options, today: "2026-12-15" },
          );
          const partner = await tx.partner.create({
            data: {
              id: "fictional-cash-plan-customer",
              name: "架空の取引先",
              kind: "customer",
              paymentClosingDay: 31,
              paymentDueMonths: 3,
              paymentDueDay: 31,
            },
          });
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
              timing: null,
              accountId: null,
              partnerId: partner.id,
              segmentId: null,
              counterparty: null,
              insured: false,
            },
            options,
          );
          const first = await loadCashPlan(tx);
          expect(first.lines[0]).toMatchObject({ timing: 3, partnerId: partner.id });
          expect(first.view.movements).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                key: "payroll:net",
                cashMonth: "2027-10",
              }),
              expect.objectContaining({
                key: "payroll:employer",
                profitMonth: "2027-10",
              }),
            ]),
          );
          await savePayrollAllowance(
            tx,
            {
              name: "架空の固定手当",
              kind: "payment",
              fixed: true,
              taxable: true,
              socialInsurance: true,
              employmentInsurance: true,
              isActive: true,
              employeeAllowances: [{ employeeId: employee.id, amount: 20_000n }],
            },
            options,
          );
          const updated = await loadCashPlan(tx);
          const plannedSalary = (plan: typeof first) =>
            plan.view.movements.find(
              ({ key, profitMonth }) => key === "payroll:salary" && profitMonth === "2027-10",
            )?.profit;
          expect(plannedSalary(first)).toBeDefined();
          expect(plannedSalary(updated)).toBe((plannedSalary(first) ?? 0n) - 20_000n);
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
