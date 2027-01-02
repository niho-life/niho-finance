// Requires features: customers deal-profit hours invoicing payroll
import type { Prisma } from "../src/prisma";
import { describe, expect, it } from "vitest";
import {
  calculatePayroll,
  calculateBonus,
  parsePayrollRunItems,
  payrollInputOf,
  serializePayrollRunItems,
  serializeBonusRunItems,
  aggregateSocialInsurance,
} from "@niho-finance/payroll";
import {
  estimateHourRate,
  integrationActor,
  saveDealOrder,
  saveDealPlan,
  saveDealItem,
  deleteDealRecord,
  attachDealTargets,
  detachDealTarget,
  saveWorkHours,
  setHoursClosedThrough,
  setCompanyFeature,
  exportBackupSnapshot,
  newId,
  createUser,
  createEmployee,
  type BackupSnapshot,
  type Tx,
} from "../src";
import { readSnapshotTables, backupTableSpecs } from "../src/backup";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { dealFixture, owner } from "./support/deals";

const rollback = new Error("rollback");
const actor = { actor: integrationActor("example") };
const orderedOn = "2026-01-05";
async function fixture(
  run: (data: Awaited<ReturnType<typeof dealFixture>> & { tx: Tx }) => Promise<void>,
) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        const data = await dealFixture(tx);
        await setCompanyFeature(tx, "payroll", true, owner);
        await run({ ...data, tx });
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}
const insurance = { kenpoPrefecture: "14", employmentInsuranceBusiness: "general" } as const;
const coverage = { health: true, care: false, pension: true, employment: false };
const taxColumn = { column: "kou", dependents: 0 } as const;
type Month = "2026-12" | "2027-01" | "2027-02";
async function payroll(tx: Tx, bonusMonth: Month, payMonths: readonly Month[]) {
  const { employee } = await createEmployee(
    tx,
    {
      name: "架空 花子",
      kind: "employee",
      birthDate: "1995-06-20",
      basePay: 300000n,
      commuteAllowance: 0n,
      socialInsured: true,
      insuredFrom: "2026-04-01",
      healthSmr: 300000n,
      pensionSmr: 300000n,
      employmentInsured: false,
      taxColumn: "kou",
      dependents: 0,
      residentTax: 0n,
    },
    owner,
  );
  const input = {
    taxablePay: 300000n,
    nonTaxablePay: 0n,
    residentTax: 0n,
    standardRemuneration: { health: 300000n, pension: 300000n },
    coverage,
    taxColumn,
    adjustments: { incomeTax: 0n, socialInsurance: 0n },
  };
  const common = { withholdingSpecialDue: false, tableIds: {}, confirmedBy: owner.actor };
  let cost = 0n;
  for (const payMonth of payMonths) {
    const paymentDate = `${payMonth}-25` as const;
    const result = calculatePayroll(
      payrollInputOf({ paymentDate, premiumMonth: payMonth }, { kind: "employee", input }),
      insurance,
    );
    const item = {
      employeeId: employee.id,
      name: employee.name,
      kind: "employee" as const,
      input,
      result,
      adjustmentNote: null,
    };
    await tx.payrollRun.create({
      data: {
        ...common,
        id: newId(),
        payMonth,
        paymentDate: new Date(paymentDate),
        premiumTiming: "same_month",
        premiumMonth: payMonth,
        residentTaxSpecialDue: false,
        payEntryId: newId(),
        items: serializePayrollRunItems([
          item,
          { ...item, employeeId: "excluded" },
        ]) as Prisma.InputJsonValue,
      },
    });
    cost += result.grossPay + aggregateSocialInsurance([result.socialInsurance]).employerTotal;
    await tx.attendanceSummary.create({
      data: {
        employeeId: employee.id,
        payMonth,
        workedMinutes: payMonth === payMonths[0] ? 6000 : 6001,
        scheduledDays: 20,
        attendedDays: 20,
        absentDays: 0,
        latenessMinutes: 0,
        overtimeMinutes: 0,
        holidayMinutes: 0,
        nightMinutes: 0,
        over60Minutes: 0,
        averageWorkMinutes: 300,
      },
    });
  }
  const bonus = {
    bonus: 100000n,
    coverage,
    taxColumn,
    previousMonth: { pay: 300000n, incomeTax: 6000n },
    priorHealthStandardBonus: 0n,
  };
  const settings = { paymentDate: `${bonusMonth}-10`, calcPeriodOver6Months: false } as const;
  const result = calculateBonus({ ...bonus, ...settings, worker: "employee" }, insurance);
  const item = {
    employeeId: employee.id,
    name: employee.name,
    kind: "employee" as const,
    input: { ...bonus, filing: null },
    result,
  };
  await tx.payrollBonusRun.create({
    data: {
      ...common,
      id: newId(),
      payMonth: bonusMonth,
      paymentDate: new Date(settings.paymentDate),
      calcPeriodOver6Months: false,
      payEntryId: newId(),
      title: "賞与",
      items: serializeBonusRunItems([
        item,
        { ...item, employeeId: "excluded" },
      ]) as Prisma.InputJsonValue,
    },
  });
  return (
    ((cost + result.bonus + aggregateSocialInsurance([result.socialInsurance]).employerTotal) *
      60n) /
    12001n
  );
}
describe.skipIf(!hasTestDatabase)("案件と工数の書き出し", () => {
  it.each([
    ["給与より前", "2026-12", ["2027-01", "2027-02"]],
    ["最後の給与より後", "2027-02", ["2026-12", "2027-01"]],
  ] as const)("複数月と%sの賞与を集計し、勤務のない人を除く", (_, bonusMonth, payMonths) =>
    fixture(async ({ tx }) => {
      // 他のテストが残した給与と勤怠に左右されないようにする。
      await tx.attendanceSummary.updateMany({ data: { workedMinutes: 0 } });
      const before = (await tx.payrollRun.findMany({ select: { items: true } })).flatMap((run) =>
        parsePayrollRunItems(run.items).map((item) => item.employeeId),
      );
      const rate = await payroll(tx, bonusMonth, payMonths);
      expect(await estimateHourRate(tx, owner)).toEqual({
        rate,
        months: 2,
        people: 1,
        excluded: 1 + new Set(before).size,
      });
      await setCompanyFeature(tx, "payroll", false, owner);
      expect(await estimateHourRate(tx, owner)).toBeNull();
    }),
  );
  it("勤務のある給与が無ければ空、給与を扱えなければ拒否", () =>
    fixture(async ({ tx }) => {
      await tx.attendanceSummary.updateMany({ data: { workedMinutes: 0 } });
      expect(await estimateHourRate(tx, owner)).toBeNull();
      const email = "accountant-hours@example.com";
      await createUser(
        tx,
        { email, role: "accountant", customerAccess: true, payrollAccess: false },
        owner,
      );
      await expect(estimateHourRate(tx, { actor: email })).rejects.toThrow("給与");
    }));
  it("連携先の記録は作成者を空にして控えに往復し、付け外しと削除を監査する", () =>
    fixture(async ({ tx, deal, recurring }) => {
      const order = await saveDealOrder(
        tx,
        deal.id,
        { orderedOn, title: "受注", amount: 100n },
        actor,
      );
      const item = await saveDealItem(
        tx,
        deal.id,
        { kind: "sales", occurredOn: orderedOn, description: "売上", amount: 80n },
        actor,
      );
      await saveDealPlan(tx, deal.id, { plannedCost: 50n }, actor);
      const [link] = await attachDealTargets(
        tx,
        deal.id,
        [{ kind: "recurring", id: recurring.id }],
        actor,
      );
      const snapshot = await exportBackupSnapshot(tx);
      const tables = readSnapshotTables(
        JSON.parse(JSON.stringify(snapshot)) as BackupSnapshot,
        backupTableSpecs(),
      );
      for (const table of ["deal_order", "deal_item", "deal_plan", "deal_link"])
        expect(tables.get(table)?.find((row) => row.dealId === deal.id)?.createdById).toBeNull();
      await detachDealTarget(tx, deal.id, link!.id, actor);
      for (const [kind, row] of [
        ["order", order],
        ["item", item],
      ] as const)
        await deleteDealRecord(
          tx,
          deal.id,
          { kind, id: row.id, expectedRevision: row.revision },
          actor,
        );
      expect(
        await tx.auditLog.count({ where: { actor: actor.actor, action: "deal_link.delete" } }),
      ).toBe(1);
    }));
  it("連携先の入れ替えは対象者・版・確定月を検査する", () =>
    fixture(async ({ tx, user, deal }) => {
      await saveDealOrder(tx, deal.id, { orderedOn, title: "受注", amount: 100n }, actor);
      const save = (minutes: number, expectedRevision?: number) =>
        saveWorkHours(
          tx,
          {
            userId: user.id,
            days: [{ date: orderedOn, expectedRevision, rows: [{ dealId: deal.id, minutes }] }],
          },
          actor,
        );
      await save(60);
      expect(await save(30)).toEqual([{ date: orderedOn, revision: 2 }]);
      await expect(save(90, 1)).rejects.toThrow("変更");
      await expect(save(1441)).rejects.toThrow();
      await setHoursClosedThrough(tx, { month: "2026-01" }, owner);
      await expect(save(30)).rejects.toThrow("確定済み");
    }));
});
