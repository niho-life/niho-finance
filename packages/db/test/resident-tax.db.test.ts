import { describe, expect, it } from "vitest";
import { newId } from "../src/ids";
import { residentTaxActionItems, saveResidentTaxNotice } from "../src/resident-tax";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

describe.skipIf(!hasTestDatabase)("resident tax notices", () => {
  it("checks each employee for the current year's notice", async () => {
    const rollback = new Error("roll back resident tax fixtures");
    await expect(
      testPrisma().$transaction(async (db) => {
        await db.employee.updateMany({ data: { residentTax: 0n } });
        const base = {
          kind: "employee" as const,
          birthDate: new Date("1990-01-01T00:00:00Z"),
          basePay: 300000n,
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou" as const,
        };
        const a = await db.employee.create({
          data: { ...base, id: newId(), name: "架空 A", residentTax: 10000n },
        });
        const b = await db.employee.create({ data: { ...base, id: newId(), name: "架空 B" } });
        const input = { year: 2094, municipality: "架空市", annual: "120000" };
        await saveResidentTaxNotice(
          db,
          { ...input, employeeId: b.id },
          { actor: "fixture@example.com" },
        );
        expect(await residentTaxActionItems(db, "2094-05-15")).toHaveLength(1);
        await saveResidentTaxNotice(
          db,
          { ...input, employeeId: a.id },
          { actor: "fixture@example.com" },
        );
        expect(await residentTaxActionItems(db, "2094-05-15")).toEqual([]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
