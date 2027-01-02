import { describe, expect, it, vi } from "vitest";
import {
  createCompany,
  getSetupProgress,
  getCompanyFeatures,
  punch,
  registerFirstOwner,
  saveDirectoryEmployee,
} from "../src";
import { createPrismaClient } from "../src/client";
import { describeDatabaseUrl } from "../src/env";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

import { attendance as dbAttendance } from "../src/features/attendance";
vi.mock("../src/features", () => ({
  get features() {
    return [dbAttendance];
  },
}));

describe.skipIf(!hasTestDatabase)("勤怠だけの会社", () => {
  it("会社情報だけの登録で開始でき、従業員が打刻できる", async () => {
    const owner = { actor: "owner@example.invalid", role: "owner" } as const;
    const admin = testPrisma();
    const url = new URL(process.env.DATABASE_URL!);
    const base = describeDatabaseUrl(url.toString()).database;
    const name = base + "_attendance_only";
    if (!/^[a-z0-9_]+$/u.test(name)) throw new Error("invalid test database");
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${base}_journal_template"`);
    url.pathname = "/" + name;
    const db = createPrismaClient({ databaseUrl: url.toString() });
    try {
      await createCompany(
        db,
        { name: "架空株式会社", foundedOn: "2026-01-01", fiscalYearEndMonth: 12 },
        owner,
      );
      expect(await getSetupProgress(db)).toMatchObject({ ready: true, current: "complete" });
      expect(await getCompanyFeatures(db)).toMatchObject({
        attendance: true,
        paidLeave: true,
        books: false,
        payroll: false,
        customers: false,
        dealProfit: false,
        hours: false,
        invoicing: false,
      });
      await registerFirstOwner(db, owner.actor, owner);
      const email = "employee@example.invalid";
      const employeeId = await saveDirectoryEmployee(
        db,
        null,
        { name: "架空 花子", kind: "employee", hiredOn: "2026-01-01", email },
        owner,
      );
      const actor = await db.user.findUniqueOrThrow({ where: { email } });
      await punch(db, {
        actor,
        employeeId,
        kind: "clock_in",
        now: new Date("2026-11-30T00:00:00Z"),
      });
      expect(await db.attendanceDay.count({ where: { employeeId } })).toBe(1);
    } finally {
      await db.$disconnect();
      await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
  });
});
