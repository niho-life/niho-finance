import { describe, expect, it, vi } from "vitest";
import {
  createCompany,
  getSetupProgress,
  getCompanyFeatures,
  punch,
  registerFirstOwner,
  saveDirectoryEmployee,
  setCompanyFeature,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { emptyTestPrisma } from "./support/prisma";

import { attendance as dbAttendance } from "../src/features/attendance";
vi.mock("../src/features", () => ({
  get features() {
    return [dbAttendance];
  },
}));

describe.skipIf(!hasTestDatabase)("勤怠だけの会社", () => {
  it("事業所だけの登録で開始でき、従業員が打刻できる", async () => {
    const rollback = new Error("rollback");
    const owner = { actor: "owner@example.invalid", role: "owner" } as const;
    await expect(
      emptyTestPrisma().$transaction(async (tx) => {
        // The setup test may have run before in this database: its company comes back.
        await tx.company.deleteMany();
        await createCompany(
          tx,
          { name: "架空株式会社", foundedOn: "2026-01-01", fiscalYearEndMonth: 12 },
          owner,
        );
        expect(await getSetupProgress(tx)).toMatchObject({ ready: true, current: "complete" });
        expect(await getCompanyFeatures(tx)).toMatchObject({
          books: false,
          payroll: false,
          invoicing: false,
        });
        await registerFirstOwner(tx, owner.actor, owner);
        await setCompanyFeature(tx, "attendance", true, owner);
        const email = "employee@example.invalid";
        const employeeId = await saveDirectoryEmployee(
          tx,
          null,
          { name: "架空 花子", kind: "employee", hiredOn: "2026-01-01", email },
          owner,
        );
        const actor = await tx.user.findUniqueOrThrow({ where: { email } });
        await punch(tx, {
          actor,
          employeeId,
          kind: "clock_in",
          now: new Date("2026-11-30T00:00:00Z"),
        });
        expect(await tx.attendanceDay.count({ where: { employeeId } })).toBe(1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
