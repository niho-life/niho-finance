import { describe, expect, it, vi } from "vitest";
import { createEmployee, saveLaborRoster, updateEmployee, workerRosterFields } from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("労働者名簿", () => {
  it("protects roster data and updates the optional separation certificate deadline", async () => {
    const db = testPrisma();
    const actor = "labor-fixture@example.com";
    vi.stubEnv(
      "NIHO_FINANCE_PERSONAL_DATA_KEYS",
      JSON.stringify({ active: "test", keys: { test: Buffer.alloc(32, 7).toString("base64url") } }),
    );
    try {
      const { employee } = await createEmployee(
        db,
        {
          name: "架空 労働者",
          kind: "employee",
          birthDate: "1990-09-05",
          hiredOn: "2026-04-01",
          leftOn: "2026-11-30",
          basePay: "260000",
          commuteAllowance: "0",
          socialInsured: false,
          employmentInsured: true,
          taxColumn: "kou",
          dependents: "0",
          residentTax: "0",
        },
        { actor, today: "2026-12-01" },
      );
      const ruleKey = `payroll.labor.${employee.id}.separation`;
      await saveLaborRoster(
        db,
        employee.id,
        { address: "架空住所", separationRequested: true },
        actor,
      );
      const row = await db.laborRoster.findUniqueOrThrow({ where: { employeeId: employee.id } });
      expect(row.encrypted).not.toContain("架空住所");
      expect(await workerRosterFields(db, employee.id, actor, "export")).toMatchObject({
        address: "架空住所",
        separationRequested: true,
      });
      const reminder = await db.calendarItem.findFirstOrThrow({ where: { ruleKey } });
      expect(reminder.dueDate.toISOString().slice(0, 10)).toBe("2026-12-11");
      const update = {
        id: employee.id,
        name: "架空 労働者",
        kind: "employee" as const,
        birthDate: "1990-09-05",
        hiredOn: "2026-04-01",
        leftOn: "2026-11-30",
        basePay: "260000",
        commuteAllowance: "0",
        socialInsured: false,
        employmentInsured: false,
        taxColumn: "kou" as const,
        dependents: "0",
        residentTax: "0",
      };
      await updateEmployee(db, update, { actor, today: "2026-12-01" });
      expect(await db.calendarItem.findFirst({ where: { ruleKey } })).toBeNull();
      await updateEmployee(
        db,
        { ...update, employmentInsured: true },
        { actor, today: "2026-12-01" },
      );
      expect(await db.calendarItem.findFirst({ where: { ruleKey } })).not.toBeNull();
      await saveLaborRoster(db, employee.id, { separationRequested: false }, actor);
      expect(await db.calendarItem.findFirst({ where: { ruleKey } })).toBeNull();
      expect(await db.auditLog.count({ where: { actor, action: "labor_roster.save" } })).toBe(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
