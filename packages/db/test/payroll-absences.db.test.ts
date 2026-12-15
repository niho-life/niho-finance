import { describe, expect, it } from "vitest";
import { loadPayrollDraft, newId, saveEmployeeAbsence } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("休業と給与", () => {
  it("翌月控除の対象月を免除し、申出書の期限と変更の監査を保存する", async () => {
    const rollback = new Error("roll back absence fixture");
    await expect(
      testPrisma().$transaction(
        async (db) => {
          const employeeId = newId();
          await db.employee.create({
            data: {
              id: employeeId,
              name: "架空の従業員",
              kind: "employee",
              birthDate: new Date("1988-05-01"),
              basePay: 300_000n,
              healthSmr: 300_000n,
              pensionSmr: 300_000n,
              taxColumn: "kou",
              socialInsured: true,
              insuredFrom: new Date("2026-11-02"),
              employmentInsured: true,
            },
          });
          const id = await saveEmployeeAbsence(
            db,
            employeeId,
            null,
            {
              kind: "childcare",
              startsOn: "2026-11-05",
              plannedThrough: "2026-11-19",
            },
            "owner@example.com",
          );
          const draft = await loadPayrollDraft(db, "2026-12");
          expect(draft.premiumMonth).toBe("2026-11");
          expect(
            draft.employees.find(({ employee }) => employee.id === employeeId)?.coverage,
          ).toEqual({ health: false, care: false, pension: false, employment: true });
          const reminder = await db.calendarItem.findFirstOrThrow({
            where: { ruleKey: `payroll.absence.${id}.start` },
          });
          expect(reminder.dueDate.toISOString().slice(0, 10)).toBe("2026-11-05");
          const audit = await db.auditLog.findFirstOrThrow({
            where: { action: "employment_absence.create", entityId: id },
          });
          expect(audit.after).toEqual({ employeeId });
          throw rollback;
        },
        { timeout: 15000 },
      ),
    ).rejects.toBe(rollback);
  });
});

describe.skipIf(!hasTestDatabase)("産前産後休業の変更届", () => {
  it("予定日より早い出産と遅い出産を変更届の候補にする", async () => {
    const rollback = new Error("roll back maternity fixture");
    await expect(
      testPrisma().$transaction(
        async (db) => {
          for (const birthOn of ["2026-10-14", "2026-10-15", "2026-10-16"]) {
            const employeeId = newId();
            await db.employee.create({
              data: {
                id: employeeId,
                name: "架空の従業員",
                kind: "employee",
                birthDate: new Date("1988-05-01"),
                basePay: 300_000n,
                healthSmr: 300_000n,
                pensionSmr: 300_000n,
                taxColumn: "kou",
                socialInsured: true,
                insuredFrom: new Date("2026-01-01"),
                employmentInsured: true,
              },
            });
            const id = await saveEmployeeAbsence(
              db,
              employeeId,
              null,
              {
                kind: "maternity",
                startsOn: "2026-09-01",
                plannedThrough: "2026-12-10",
                birthDueOn: "2026-10-15",
                birthOn,
              },
              "owner@example.com",
            );
            const reminder = await db.calendarItem.findFirst({
              where: { ruleKey: `payroll.absence.${id}.end` },
            });
            if (birthOn === "2026-10-15") expect(reminder).toBeNull();
            else expect(reminder?.dueDate.toISOString().slice(0, 10)).toBe(birthOn);
          }
          throw rollback;
        },
        { timeout: 15000 },
      ),
    ).rejects.toBe(rollback);
  });
});
