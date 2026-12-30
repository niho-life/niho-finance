import { describe, expect, it } from "vitest";
import {
  createEmployee,
  completeCalendarItem,
  loadInitialLaborFilings,
  reopenCalendarItem,
  saveLaborInsuranceSettings,
} from "../src";
import { LABOR_INSURANCE_FILING_PREFIX, syncInitialLaborFilings } from "../src/labor-insurance";
import { lockSettings } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("初めて従業員を雇った場合の届出", () => {
  it("初回だけ期限を出し、労働保険番号の登録後は取り下げる", async () => {
    const db = testPrisma();
    const rollback = new Error("rollback test data");
    const actor = "owner@example.com";
    await expect(
      db.$transaction(async (tx) => {
        await tx.employee.updateMany({ data: { hiredOn: null } });
        await tx.calendarItem.deleteMany({
          where: { ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
        });
        await tx.company.updateMany({
          data: { laborInsuranceNumber: null, employmentOfficeNumber: null },
        });
        const input = {
          birthDate: "1990-01-01",
          hiredOn: "2028-11-01",
          basePay: "200000",
          commuteAllowance: "0",
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
          dependents: 0,
          residentTax: "0",
        };
        const filings = () =>
          tx.calendarItem.findMany({
            where: { ruleKey: { startsWith: LABOR_INSURANCE_FILING_PREFIX } },
            orderBy: { ruleKey: "asc" },
          });
        await createEmployee(tx, { ...input, name: "役員", kind: "officer" }, { actor });
        expect(await filings()).toHaveLength(0);
        const hired = await createEmployee(
          tx,
          { ...input, name: "従業員", kind: "employee", employmentInsured: true },
          { actor },
        );
        const initial = await filings();
        expect(initial.map((row) => row.dueDate.toISOString().slice(0, 10))).toEqual([
          "2028-11-11",
          "2028-11-11",
          "2028-12-21",
        ]);
        expect(await loadInitialLaborFilings(tx)).toMatchObject({
          laborWages: 1_000_000n,
          employmentWages: 1_000_000n,
          laborCount: 1,
          employmentCount: 1,
        });
        await tx.employee.update({
          where: { id: hired.employee.id },
          data: {
            payType: "daily",
            unitPay: 9600n,
            dailyWorkMinutes: 480,
            commuteDaily: true,
            commuteAllowance: 500n,
          },
        });
        // (200000 + 500 × 20) × 5 か月
        expect(await loadInitialLaborFilings(tx)).toMatchObject({
          laborWages: 1050000n,
          employmentWages: 1050000n,
        });
        await tx.employee.update({
          where: { id: hired.employee.id },
          data: {
            payType: "monthly",
            unitPay: null,
            dailyWorkMinutes: null,
            commuteDaily: false,
            commuteAllowance: 0n,
            employmentInsured: false,
          },
        });
        await syncInitialLaborFilings(tx, actor);
        expect((await filings())[0]?.completedAt).not.toBeNull();
        await tx.employee.update({
          where: { id: hired.employee.id },
          data: { employmentInsured: true },
        });
        await syncInitialLaborFilings(tx, actor);
        const restored = (await filings()).find((row) => row.ruleKey?.endsWith("employment"));
        expect(restored?.completedAt).toBeNull();
        await completeCalendarItem(tx, restored!.id, { actor });
        expect(
          (await loadInitialLaborFilings(tx))?.filings.find((row) => row.key === "employment")
            ?.completed,
        ).toBe(true);
        await syncInitialLaborFilings(tx, actor);
        expect(
          (await filings()).find((row) => row.id === restored!.id)?.completedAt,
        ).not.toBeNull();
        await saveLaborInsuranceSettings(
          tx,
          {
            laborInsuranceNumber: "00000000000000",
            employmentOfficeNumber: "",
            workersCompensationIndustry: "98",
          },
          actor,
        );
        await createEmployee(
          tx,
          { ...input, name: "従業員 二人目", kind: "employee", employmentInsured: true },
          { actor },
        );
        const after = await filings();
        expect(after.map((row) => row.id)).toEqual(initial.map((row) => row.id));
        expect(after.every((row) => row.completedAt && row.completedBy === actor)).toBe(true);
        await expect(reopenCalendarItem(tx, after[0]!.id, { actor })).rejects.toThrow(/保険番号/);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("事業所の変更と同時に保存しても、互いに待ち続けない", async () => {
    const db = testPrisma();
    const rollback = new Error("rollback test data");
    const saving: Promise<unknown>[] = [];
    await expect(
      db.$transaction(
        async (tx) => {
          // As 期間を編集 does: the company row first, the labour filings afterwards.
          await lockSettings(tx, "company");
          await tx.company.updateMany({ data: { fiscalYearStartMonth: 10 } });
          const save = db.$transaction(
            async (other) => {
              await saveLaborInsuranceSettings(
                other,
                {
                  laborInsuranceNumber: "00000000000001",
                  employmentOfficeNumber: "",
                  workersCompensationIndustry: "98",
                },
                "owner@example.com",
              );
              throw rollback;
            },
            { timeout: 20_000 },
          );
          save.catch(() => undefined);
          saving.push(save);
          await expect
            .poll(
              async () => {
                const [row] = await tx.$queryRaw<{ waiting: number }[]>`
                  SELECT count(*)::int AS "waiting" FROM pg_locks WHERE NOT granted`;
                return row?.waiting;
              },
              { timeout: 10_000 },
            )
            .toBeGreaterThan(0);
          await syncInitialLaborFilings(tx, "owner@example.com");
          throw rollback;
        },
        { timeout: 20_000 },
      ),
    ).rejects.toBe(rollback);
    await expect(saving[0]).rejects.toBe(rollback);
  });
});
