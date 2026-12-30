import { describe, expect, it, vi } from "vitest";
import {
  CASH_PLAN_TRANSFER_COLUMNS,
  cashPlanTransferRows,
  captureCashPlanMonthStart,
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
  it("round-trips manual lines and compares closed months with a plan captured before the month", async () => {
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
          const segment = await tx.segment.findFirstOrThrow({ where: { code: "contract" } });
          await tx.user.create({
            data: {
              id: "cash-plan-test-user",
              email: options.actor,
              employeeId: employee.id,
              defaultSegmentId: segment.id,
            },
          });
          const insurance = await tx.account.findFirstOrThrow({
            where: { planningRole: "employer_insurance" },
          });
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
          const first = await loadCashPlan(tx, undefined, undefined, 12, { payrollDetail: true });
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
                segmentId: segment.id,
                accountId: insurance.id,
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
          const updated = await loadCashPlan(tx, undefined, undefined, 12, { payrollDetail: true });
          const plannedSalary = (plan: typeof first) =>
            plan.view.movements.find(
              ({ key, profitMonth, segmentId }) =>
                key === "payroll:salary" && profitMonth === "2027-10" && segmentId === segment.id,
            )?.profit;
          expect(plannedSalary(first)).toBeDefined();
          await tx.employee.update({
            where: { id: employee.id },
            data: {
              payType: "hourly",
              unitPay: 1200n,
              dailyWorkMinutes: 480,
              commuteAllowance: 500n,
              commuteDaily: true,
            },
          });
          const estimate = await loadCashPlan(tx, undefined, undefined, 12, {
            payrollDetail: true,
          });
          // 300000 円の見込みと 500 円 × 20 日を使う。
          expect(plannedSalary(estimate)).toBe(plannedSalary(updated));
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

          const hire = {
            kind: "hire",
            name: "架空の採用",
            direction: "out",
            amount: "250000",
            startMonth: "2027-01",
            endMonth: "2027-01",
            growthYen: "0",
            growthBps: 0,
            timing: 0,
            accountId: null,
            partnerId: null,
            segmentId: null,
            counterparty: null,
            insured: true,
          } as const;
          const payroll = { ...options, payrollDetail: true };
          const hireLine = await saveCashPlanLine(tx, null, hire, payroll);
          const before = await loadCashPlan(tx, "2026-12-31", undefined, 12, {
            payrollDetail: true,
          });
          expect(before.view.movements).toContainEqual(
            expect.objectContaining({
              key: `manual:${hireLine}:employer`,
              accountId: insurance.id,
              segmentId: segment.id,
            }),
          );
          const plannedClosing = before.view.columns[1]?.closing;
          expect(typeof plannedClosing).toBe("bigint");
          vi.setSystemTime(new Date("2026-12-31T14:55:00Z"));
          expect(await captureCashPlanMonthStart(tx, new Date("2026-12-31T14:55:00Z"))).toBe(true);
          await saveCashPlanLine(tx, hireLine, { ...hire, amount: "300000" }, payroll);
          expect(await captureCashPlanMonthStart(tx, new Date("2026-12-31T14:59:00Z"))).toBe(false);
          const year = await tx.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
          vi.setSystemTime(new Date("2027-02-01T00:00:00Z"));
          await closeFiscalYearThrough(tx, year.id, { lockedThrough: "2027-01-31" }, options);
          const closed = await loadCashPlan(tx, undefined, undefined, 12, { payrollDetail: true });
          expect(closed.view.columns[0]).toMatchObject({
            key: "2026-12",
            actual: true,
            difference: null,
          });
          const january = closed.view.columns[1];
          expect(january).toMatchObject({
            key: "2027-01",
            actual: true,
          });
          expect(january?.difference).toBe((january?.closing ?? 0n) - (plannedClosing ?? 0n));
          vi.setSystemTime(new Date("2027-11-30T14:55:00Z"));
          expect(await captureCashPlanMonthStart(tx, new Date("2027-11-30T14:55:00Z"))).toBe(true);
          expect(
            await tx.cashPlanVersion.findFirst({ where: { kind: "month_start", key: "2027-12" } }),
          ).not.toBeNull();
          expect(await tx.journalEntry.count()).toBe(booked);
          expect(
            await tx.auditLog.count({
              where: {
                action: "cash_plan_version.month_start",
                entityId: (
                  await tx.cashPlanVersion.findFirstOrThrow({
                    where: { kind: "month_start", key: "2027-01" },
                  })
                ).id,
              },
            }),
          ).toBe(1);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      vi.useRealTimers();
    }
  });
});
