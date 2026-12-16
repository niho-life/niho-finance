import { describe, expect, it } from "vitest";
import {
  createEmployee,
  loadOfficerPay,
  loadPayrollDraft,
  saveOfficerRevision,
  saveOfficerTerms,
  setEmployeeActive,
  updateEmployee,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("役員の就任、報酬と期限", () => {
  it("creates the three filings and uses the effective pay amount while auditing revisions and departure", async () => {
    const db = testPrisma();
    const actor = { actor: "tester@example.com", today: "2026-12-15" as const };
    const input = {
      name: "架空 役員",
      kind: "officer",
      hiredOn: "2026-12-15",
      birthDate: "1980-04-10",
      basePay: 300_000n,
      commuteAllowance: 0n,
      socialInsured: true,
      insuredFrom: "2026-12-15",
      healthSmr: 300_000n,
      pensionSmr: 300_000n,
      employmentInsured: false,
      taxColumn: "kou",
      dependents: 0,
      residentTax: 0n,
    };
    const { employee } = await createEmployee(db, input, actor);
    try {
      await saveOfficerTerms(
        db,
        {
          employeeId: employee.id,
          resolutionOn: "2026-12-14",
          reappointedOn: "",
          extraordinaryOn: "",
          bonusPlanned: true,
        },
        actor,
      );
      const page = await loadOfficerPay(db, employee.id);
      expect(
        page.deadlines.map(({ ruleKey, dueDate }) => [ruleKey?.split(".").at(3), dueDate]),
      ).toEqual([
        ["social_insurance", "2026-12-20"],
        ["appointment", "2026-12-29"],
        ["advance_bonus", "2027-01-14"],
      ]);
      for (const reappointedOn of ["2027-01-05", "2027-01-12"]) {
        await saveOfficerTerms(
          db,
          {
            employeeId: employee.id,
            resolutionOn: reappointedOn,
            reappointedOn,
            extraordinaryOn: "",
            bonusPlanned: true,
          },
          actor,
        );
        const key = `payroll.officer.${employee.id}.`;
        const next = await db.calendarItem.findMany({
          where: {
            completedAt: null,
            OR: [
              { ruleKey: `${key}renewal.${reappointedOn}` },
              { ruleKey: { startsWith: `${key}advance_bonus.`, endsWith: `.${reappointedOn}` } },
            ],
          },
        });
        expect(next).toHaveLength(2);
        await db.calendarItem.updateMany({
          where: { id: { in: next.map(({ id }) => id) } },
          data: { completedAt: new Date(), completedBy: actor.actor },
        });
      }
      const saved = await saveOfficerRevision(
        db,
        {
          employeeId: employee.id,
          decisionOn: "2027-02-02",
          firstPayMonth: "2027-03",
          amount: "400000",
          reason: "regular",
        },
        actor,
      );
      expect(saved).toMatchObject({ warning: "late", difference: 100_000n });
      const before = await loadPayrollDraft(db, "2027-02");
      const after = await loadPayrollDraft(db, "2027-03");
      expect(
        before.input.items.find(({ employeeId }) => employeeId === employee.id)?.taxablePay,
      ).toBe(300_000n);
      expect(
        after.input.items.find(({ employeeId }) => employeeId === employee.id)?.taxablePay,
      ).toBe(400_000n);
      await updateEmployee(db, { ...input, id: employee.id, leftOn: "2027-03-31" }, actor);
      expect((await loadOfficerPay(db, employee.id)).deadlines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            dueDate: "2027-04-14",
            ruleKey: `payroll.officer.${employee.id}.retirement`,
          }),
        ]),
      );
      const logs = await db.auditLog.findMany({ where: { entityId: employee.id } });
      expect(logs.map(({ action }) => action)).toEqual(
        expect.arrayContaining([
          "officer_terms.update",
          "officer_pay_revision.create",
          "employee.update",
        ]),
      );
    } finally {
      await setEmployeeActive(db, { id: employee.id, isActive: false }, actor);
      await db.calendarItem.updateMany({
        where: {
          OR: [
            { ruleKey: { startsWith: `payroll.hire.${employee.id}.` } },
            { ruleKey: { startsWith: `payroll.officer.${employee.id}.` } },
            { ruleKey: { startsWith: `payroll.leave.${employee.id}.` } },
          ],
        },
        data: { completedAt: new Date(), completedBy: actor.actor },
      });
    }
  });
});
