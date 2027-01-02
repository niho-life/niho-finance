// Requires features: attendance expenses journal-export
import { expect, it, vi } from "vitest";
import {
  availableCompanyFeatures,
  closeAttendance,
  getCompanyFeatures,
  getWorkSettings,
  listExpenseItems,
  previewAttendanceClosing,
  punch,
  registerLeaveGrants,
  saveDirectoryEmployee,
  saveExpenseReport,
  saveWorkSettings,
  setCompanyFeature,
} from "../src";
import { attendance } from "../src/features/attendance";
import { expenses } from "../src/features/expenses";
import { journalExport } from "../src/features/journal-export";
import { hasTestDatabase } from "./support/database";
import {
  day,
  email,
  owner,
  registerCompany,
  setupAccounting,
  withFeatureDatabase,
} from "./support/feature-database";

const installed = vi.hoisted(() => ({ expenses: false }));
vi.mock("../src/features", () => ({
  get features() {
    return installed.expenses ? [expenses, attendance, journalExport] : [attendance];
  },
}));

it.skipIf(!hasTestDatabase)("勤怠の会社に経費を足し、同じ従業員で申請する", () =>
  withFeatureDatabase("attendance_expenses", async (db) => {
    await registerCompany(db);
    const keys = () => availableCompanyFeatures().map(({ key }) => key);
    expect(keys()).toEqual(["paidLeave", "attendance", "chatNotifications", "externalApi"]);
    expect(await getCompanyFeatures(db)).toMatchObject({
      attendance: true,
      paidLeave: true,
      expenseRequests: false,
      payables: false,
    });
    const manager = await db.user.findUniqueOrThrow({ where: { email: owner.actor } });
    const employeeId = await saveDirectoryEmployee(
      db,
      null,
      {
        name: "架空 花子",
        kind: "employee",
        hiredOn: "2026-11-30",
        email,
      },
      owner,
    );
    const worker = await db.user.findUniqueOrThrow({ where: { email } });
    await saveWorkSettings(
      db,
      {
        ...(await getWorkSettings(db, manager)),
        wageClosingDay: 31,
        weekdays: [1, 2, 3, 4, 5],
        legalHoliday: 0,
        publicHolidaysOff: false,
      },
      manager,
    );
    await registerLeaveGrants(db, manager, [
      { employeeId, source: "manual", days: 10, baseOn: "2026-11-30" },
    ]);
    for (const [kind, hour] of [
      ["clock_in", "00"],
      ["break_start", "03"],
      ["break_end", "04"],
      ["clock_out", "09"],
    ] as const)
      await punch(db, {
        actor: worker,
        employeeId,
        kind,
        now: new Date("2026-11-30T" + hour + ":00:00Z"),
      });
    const month = "2026-11";
    const { employees } = await previewAttendanceClosing(db, { month, actor: manager, employeeId });
    await closeAttendance(db, { month, employees }, manager);
    const records = async () => ({
      employee: await db.employee.findUniqueOrThrow({ where: { id: employeeId } }),
      punches: await db.attendancePunch.findMany({
        where: { employeeId },
        orderBy: { punchedAt: "asc" },
      }),
      grant: await db.leaveGrant.findFirstOrThrow({ where: { employeeId } }),
      closing: await db.attendanceClosing.findFirstOrThrow({ where: { employeeId, month } }),
    });
    const original = await records();
    expect(original.punches).toHaveLength(4);
    installed.expenses = true;
    expect(keys()).toEqual([
      "payables",
      "expenseRequests",
      "preapproval",
      "paidLeave",
      "attendance",
      "chatNotifications",
      "externalApi",
    ]);
    expect(await getCompanyFeatures(db)).toMatchObject({
      attendance: true,
      paidLeave: true,
      payables: true,
      expenseRequests: true,
      preapproval: false,
      books: false,
    });
    await setupAccounting(db);
    const item = (await listExpenseItems(db))[0]!;
    await saveExpenseReport(
      db,
      {
        title: "架空申請",
        lines: [{ itemId: item.id, spentOn: day, description: "架空交通費", amount: "800" }],
      },
      worker,
    );
    expect(await records()).toEqual(original);
    await setCompanyFeature(db, "payables", false, owner);
    installed.expenses = false;
    expect(keys()).not.toContain("payables");
    installed.expenses = true;
    expect((await getCompanyFeatures(db)).payables).toBe(false);
  }),
);
