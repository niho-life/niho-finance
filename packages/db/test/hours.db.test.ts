// Requires features: hours customers deal-profit attendance
import { expect, it, describe } from "vitest";
import { addDays } from "@niho-finance/ledger";
import {
  createCustomer,
  createDeal,
  saveDealHours,
  saveWorkHours,
  loadHoursCalendar,
  loadHoursReport,
  hoursReportRange,
  readWorkHours,
  closingWarnings,
  loadDealHours,
  saveWorkCategory,
  listHourTargets,
  saveHourRate,
  previewHourRate,
  setHoursClosedThrough,
  setCompanyFeature,
  featureBackupDenial,
  saveDirectoryEmployee,
  todayInJapan,
  getDealProfit,
  listDealProfit,
  newId,
  type Tx,
} from "../src";
import { attendanceDays } from "../src/features/attendance";
import { toDbDate } from "../src/dates";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const owner = { actor: "owner@example.com", role: "owner" as const };
const rollback = new Error("rollback");
const date = "2026-01-05" as const;
const next = "2026-01-06" as const;
async function fixture(test: (tx: Tx, dealId: string, userId: string) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await setCompanyFeature(tx, "customers", true, owner);
        await setCompanyFeature(tx, "hours", true, owner);
        const user = await tx.user.findUniqueOrThrow({ where: { email: owner.actor } });
        const customer = await createCustomer(
          tx,
          { name: "架空商事", kind: "company", phone: "03-0000-0000" },
          owner,
        );
        const deal = await createDeal(
          tx,
          customer.id,
          { title: "架空制作", amount: "12000" },
          owner,
        );
        await test(tx, deal.id, user.id);
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}
function day(dealId: string, minutes = 60, expectedRevision = 0) {
  return { date, expectedRevision, rows: [{ dealId, minutes, note: "架空のメモ" }] };
}
async function open(tx: Tx, dealId: string) {
  await saveDealHours(
    tx,
    dealId,
    { isOpen: true, plannedMinutes: 120, expectedRevision: 0 },
    owner,
  );
}
describe.skipIf(!hasTestDatabase)("工数", () => {
  it("日曜始まりの月と週、月外の日、休日を判定する", () =>
    fixture(async (tx) => {
      await setCompanyFeature(tx, "attendance", false, owner);
      const calendar = await loadHoursCalendar(tx, { date, view: "month" }, owner);
      expect([calendar.start, calendar.end, calendar.days.length]).toEqual([
        "2025-12-28",
        "2026-01-31",
        35,
      ]);
      expect(calendar.days.filter((d) => d.inPeriod)).toHaveLength(31);
      expect(calendar.days[0]).toMatchObject({ off: true, inPeriod: false });
      expect(calendar.days.find((d) => d.date === "2026-01-12")?.off).toBe(true);
      expect(calendar.days.find((d) => d.date === date)?.off).toBe(false);
      expect((await loadHoursCalendar(tx, { date, view: "week" }, owner)).start).toBe("2026-01-04");
    }));
  it("日別・月別の列と絞り込み後のCSVの元データが分単位で一致する", () =>
    fixture(async (tx, dealId, userId) => {
      await open(tx, dealId);
      const category = await tx.workCategory.findFirstOrThrow({ where: { isActive: true } });
      await saveWorkHours(
        tx,
        {
          days: [
            day(dealId, 31),
            { ...day(dealId, 73), date: next },
            { ...day(dealId, 19), date: "2025-08-31" },
            { ...day(dealId, 23), date: "2025-07-31" },
            {
              date: "2026-01-07",
              expectedRevision: 0,
              rows: [{ categoryId: category.id, minutes: 14 }],
            },
          ],
        },
        owner,
      );
      for (const unit of ["day", "month"] as const) {
        const query = { month: "2026-01", unit, userIds: [userId], dealIds: [dealId] };
        const report = await loadHoursReport(tx, query, owner);
        const csv = await readWorkHours(tx, hoursReportRange(query));
        const total = csv.reduce((n, r) => n + r.minutes, 0);
        expect(total).toBe(unit === "day" ? 104 : 123);
        expect(report.columns.length).toBe(unit === "day" ? 31 : 6);
        expect(report.people.map((p) => p.total)).toEqual([total]);
        expect(report.deals.map((d) => d.minutes)).toEqual([total]);
        for (const item of [report.people[0]!, report.deals[0]!])
          expect(Object.values(item.columns).reduce((n, m) => n + m, 0)).toBe(total);
        expect(report.people[0]!.columns[unit === "day" ? date : "2026-01"]).toBe(
          unit === "day" ? 31 : 104,
        );
      }
    }));
  it("確定済みの日を含む一括登録は開いている日も保存しない", () =>
    fixture(async (tx, dealId, userId) => {
      await open(tx, dealId);
      await setHoursClosedThrough(tx, { month: "2026-01" }, owner);
      await expect(
        saveWorkHours(tx, { days: [{ ...day(dealId), date: "2026-02-01" }, day(dealId)] }, owner),
      ).rejects.toThrow("確定");
      expect(await tx.workHour.count({ where: { userId, dealId } })).toBe(0);
    }));
  it("対象・日付・合計・版を検査し、削除した行を同じIDで戻す", () =>
    fixture(async (tx, dealId, userId) => {
      const save = (...days: unknown[]) => saveWorkHours(tx, { days }, owner);
      await expect(save(day(dealId))).rejects.toThrow("追加できない");
      await open(tx, dealId);
      const category = await tx.workCategory.findFirstOrThrow({ where: { isActive: true } });
      await expect(save({ ...day(dealId), date: addDays(todayInJapan(), 1) })).rejects.toThrow(
        "今日",
      );
      await expect(
        save({
          date,
          expectedRevision: 0,
          rows: [
            { dealId, minutes: 1440 },
            { categoryId: category.id, minutes: 1 },
          ],
        }),
      ).rejects.toThrow("24時間");
      await save(day(dealId));
      const where = { userId, dealId };
      const first = await tx.workHour.findFirstOrThrow({ where });
      await expect(save({ ...day(dealId), date: next }, day(dealId))).rejects.toThrow(date);
      expect(await tx.workHour.count({ where })).toBe(1);
      await save(day(dealId, 0, 1));
      expect(
        (await tx.workHour.findUniqueOrThrow({ where: { id: first.id } })).deletedAt,
      ).not.toBeNull();
      await save(day(dealId, 45, 2));
      expect(await tx.workHour.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
        minutes: 45,
        deletedAt: null,
      });
      const logs = await tx.auditLog.findMany({ where: { entityId: first.id } });
      expect(logs).toHaveLength(3);
      expect(JSON.stringify(logs)).not.toContain("架空のメモ");
      await saveDealHours(
        tx,
        dealId,
        { isOpen: false, plannedMinutes: null, expectedRevision: 1 },
        owner,
      );
      await save(day(dealId, 30, 3));
      await expect(save({ ...day(dealId), date: next })).rejects.toThrow("追加できない");
    }));
  it("利用者の権限、代理修正、案件の公開項目と控え", () =>
    fixture(async (tx, dealId, userId) => {
      await open(tx, dealId);
      const staff = await tx.user.create({
        data: { id: newId(), role: "employee", email: "worker@example.invalid" },
      });
      const actor = { actor: staff.email };
      const viewer = await tx.user.create({
        data: { id: newId(), role: "viewer", email: "viewer@example.invalid" },
      });
      const accountant = await tx.user.create({
        data: {
          id: newId(),
          role: "accountant",
          customerAccess: true,
          email: "accountant@example.invalid",
        },
      });
      expect((await listHourTargets(tx, actor)).find((d) => d.id === dealId)).toEqual({
        id: dealId,
        title: "架空制作",
        customerName: "架空商事",
      });
      const input = { days: [day(dealId)] };
      await expect(saveWorkHours(tx, input, { actor: viewer.email })).rejects.toThrow("権限");
      await expect(loadHoursReport(tx, { month: "2026-01", unit: "day" }, actor)).rejects.toThrow(
        "権限",
      );
      await expect(
        saveWorkCategory(
          tx,
          { name: "架空", position: 6, isActive: true },
          { actor: accountant.email },
        ),
      ).rejects.toThrow("管理者");
      await expect(
        saveHourRate(tx, { month: "2026-01", amount: 1000n }, { actor: accountant.email }),
      ).rejects.toThrow("給与");
      await expect(saveWorkHours(tx, { ...input, userId, reason: "修正" }, actor)).rejects.toThrow(
        "管理者",
      );
      await expect(
        saveWorkHours(tx, { ...input, userId: staff.id, reason: "修正" }, owner),
      ).rejects.toThrow("無効");
      await tx.user.update({ where: { id: staff.id }, data: { isActive: false } });
      await expect(saveWorkHours(tx, { ...input, userId: staff.id }, owner)).rejects.toThrow(
        "理由",
      );
      await saveWorkHours(tx, { ...input, userId: staff.id, reason: "退職後の訂正" }, owner);
      expect(await tx.auditLog.count({ where: { reason: "退職後の訂正" } })).toBe(1);
      await setCompanyFeature(tx, "payroll", false, owner);
      await setCompanyFeature(tx, "attendance", true, owner);
      const retiredId = await saveDirectoryEmployee(
        tx,
        null,
        {
          name: "架空 退職",
          kind: "employee",
          hiredOn: "2025-01-01",
          leftOn: "2026-02-01",
          email: "retired@example.invalid",
        },
        owner,
      );
      const retired = await tx.user.findUniqueOrThrow({ where: { employeeId: retiredId } });
      await expect(saveWorkHours(tx, input, { actor: retired.email })).rejects.toThrow("権限");
      await saveWorkHours(tx, { ...input, userId: retired.id, reason: "退職後の訂正" }, owner);
      await setCompanyFeature(tx, "hours", false, owner);
      expect(await featureBackupDenial(tx, { role: "employee", customerAccess: true })).toContain(
        "工数",
      );
    }));
  it("単価の差、月別の粗利、確定・解除と切替", () =>
    fixture(async (tx, dealId) => {
      await open(tx, dealId);
      await saveWorkHours(
        tx,
        { days: [day(dealId, 90), { ...day(dealId, 30), date: "2026-02-01" }] },
        owner,
      );
      const rate = { month: "2026-01", amount: 1001n };
      expect(await previewHourRate(tx, rate, owner)).toEqual({ deals: 1, difference: 2001n });
      await saveHourRate(tx, rate, owner);
      const first = await tx.hourRate.findFirstOrThrow({
        where: { deletedAt: null, fromMonth: new Date("2026-01-01") },
      });
      expect(await loadDealHours(tx, dealId, owner)).toMatchObject({
        minutes: 120,
        cost: 2001n,
        missing: false,
        months: [
          { month: "2026-02", minutes: 30, cost: 500n, people: [{ minutes: 30 }] },
          { month: "2026-01", minutes: 90, cost: 1501n, people: [{ minutes: 90 }] },
        ],
      });
      const change = { ...rate, id: first.id, amount: 1200n };
      expect(await previewHourRate(tx, change, owner)).toEqual({ deals: 1, difference: 399n });
      await saveHourRate(tx, change, owner);
      await setCompanyFeature(tx, "dealProfit", true, owner);
      const profit = async () => (await getDealProfit(tx, dealId))!.deal;
      expect((await profit()).cost).toBe(2400n);
      expect(
        (await listDealProfit(tx, { status: "all", from: "2026-02", to: "2026-02" })).deals.find(
          (d) => d.id === dealId,
        )?.cost,
      ).toBe(600n);
      // 一覧でも、単価の無い月に時間があれば知らせる。期間に入らない月は数えない。
      await saveWorkHours(tx, { days: [{ ...day(dealId, 60), date: "2025-12-01" }] }, owner);
      const missing = async (month: string) =>
        (await listDealProfit(tx, { status: "all", from: month, to: month })).deals.find(
          (d) => d.id === dealId,
        )?.labour?.missing;
      expect([await missing("2025-12"), await missing("2026-02")]).toEqual([true, false]);
      await saveWorkHours(tx, { days: [{ ...day(dealId, 0, 1), date: "2025-12-01" }] }, owner);
      await setCompanyFeature(tx, "hours", false, owner);
      expect((await profit()).cost).toBe(0n);
      await setCompanyFeature(tx, "hours", true, owner);
      expect((await profit()).cost).toBe(2400n);
      await setHoursClosedThrough(tx, { month: "2026-01" }, owner);
      await expect(saveWorkHours(tx, { days: [day(dealId, 60, 1)] }, owner)).rejects.toThrow(
        "確定",
      );
      await expect(saveHourRate(tx, rate, owner)).rejects.toThrow("確定");
      await expect(saveHourRate(tx, { id: first.id, remove: true }, owner)).rejects.toThrow("確定");
      await expect(setHoursClosedThrough(tx, { month: null }, owner)).rejects.toThrow("理由");
      await setHoursClosedThrough(tx, { month: null, reason: "集計の訂正" }, owner);
      await saveWorkHours(tx, { days: [day(dealId, 60, 1)] }, owner);
    }));
  it("勤務状態と対象、切のときの空の結果", () =>
    fixture(async (tx, _dealId, userId) => {
      await setCompanyFeature(tx, "payroll", false, owner);
      await setCompanyFeature(tx, "attendance", true, owner);
      const employeeId = await saveDirectoryEmployee(
        tx,
        null,
        {
          name: "架空 花子",
          kind: "employee",
          hiredOn: "2026-01-01",
          email: "workday@example.invalid",
        },
        owner,
      );
      const today = todayInJapan();
      const start = new Date();
      const common = { employeeId, updatedBy: userId, source: "entry" as const, breaks: [] };
      const at = (n: number) => toDbDate(addDays(today, n));
      await tx.attendanceDay.createMany({
        data: [
          {
            ...common,
            workDate: at(-4),
            startAt: at(-4),
            endAt: new Date(at(-4).getTime() + 3600000),
          },
          { ...common, workDate: at(-3), leave: "absence" },
          {
            ...common,
            workDate: at(-2),
            startAt: at(-2),
            endAt: new Date(at(-2).getTime() + 28800000),
          },
          { ...common, workDate: at(-1) },
          { ...common, workDate: at(0), startAt: start },
        ],
      });
      const workday = "2026-01-07" as const;
      await tx.employeeWorkTerms.upsert({
        where: { employeeId },
        create: { employeeId, weekdays: [3, 4], recordsAttendance: true },
        update: { weekdays: [3, 4] },
      });
      await tx.companyHoliday.create({ data: { date: toDbDate(workday), name: "架空休日" } });
      const calendar = await loadHoursCalendar(
        tx,
        { date: workday, view: "week" },
        { actor: "workday@example.invalid" },
      );
      expect(calendar.days.find((d) => d.date === workday)?.off).toBe(true);
      expect(calendar.days.find((d) => d.date === "2026-01-08")?.off).toBe(false);
      expect(calendar.days.find((d) => d.date === date)?.off).toBe(true);
      const range = { employeeId, from: addDays(today, -5), to: today };
      expect((await attendanceDays(tx, range)).days.map((d) => [d.state, d.minutes])).toEqual([
        ["finished", 60],
        ["leave", null],
        ["problem", null],
        ["working", null],
      ]);
      expect(
        (
          await loadHoursCalendar(
            tx,
            { date: today, view: "week" },
            { actor: "workday@example.invalid" },
          )
        ).unfilled,
      ).toEqual([addDays(today, -4)]);
      await expect(attendanceDays(tx, { ...range, from: addDays(today, -62) })).rejects.toThrow(
        "62",
      );
      // 工数を始める前の勤務は、確定の前の確認で数えない。
      await tx.attendanceDay.create({
        data: {
          ...common,
          workDate: at(-100),
          startAt: at(-100),
          endAt: new Date(at(-100).getTime() + 3600000),
        },
      });
      const unfilled = { name: "架空 花子", count: 1 };
      const month = addDays(today, -4).slice(0, 7);
      expect(await closingWarnings(tx, month, owner)).toContainEqual(unfilled);
      const category = await tx.workCategory.findFirstOrThrow({ where: { isActive: true } });
      await tx.workHour.create({
        data: { id: newId(), userId, workDate: at(-4), categoryId: category.id, minutes: 60 },
      });
      expect(await closingWarnings(tx, today.slice(0, 7), owner)).toContainEqual(unfilled);
      await tx.employeeWorkTerms.upsert({
        where: { employeeId },
        create: { employeeId, recordsAttendance: false },
        update: { recordsAttendance: false },
      });
      expect((await attendanceDays(tx, range)).employees).toEqual([]);
      await setCompanyFeature(tx, "attendance", false, owner);
      expect(await attendanceDays(tx, range)).toEqual({ employees: [], days: [] });
    }));
});
