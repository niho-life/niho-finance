import { describe, expect, it } from "vitest";
import { addDays } from "@niho-finance/ledger";
import {
  requestLeave,
  reviewLeaveRequest,
  requestLeaveCancellation,
  cancelLeaveRequest,
  getLeaveRequest,
  listPendingLeaveRequests,
  loadOwnLeave,
  previewLeaveRequest,
  todayInJapan,
  registerLeaveGrants,
  saveLeaveMonthDay,
  registerLeaveUse,
  cancelLeaveGrant,
  cancelLeaveUse,
  paidLeaveWork,
  loadPaidLeave,
  countOpenFeatureWork,
  setCompanyFeature,
  loadOwnAttendance,
  closeAttendance,
  attendanceActions,
  previewAttendanceClosing,
  reopenAttendance,
  loadOvertimeLimits,
  setDayTypes,
  previewAttendance,
  saveAttendance,
  loadPunchClock,
  decideCorrection,
  enterWorkday,
  getAttendanceCorrection,
  getWorkSettings,
  listAttendanceMonth,
  listOwnMonth,
  listPendingCorrections,
  loadActionCenter,
  newId,
  punch,
  requestCorrection,
  saveCompanyHolidays,
  saveEmployeeWorkTerms,
  saveWorkSettings,
  withdrawCorrection,
} from "../src";
import type { Tx } from "../src/transaction";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

const workDate = "2026-12-01" as const;
const start = "2026-12-01T00:00:00.000Z";
const end = "2026-12-01T06:00:00.000Z";
const after = { start, end, breaks: [] };
const noWork = { start: null, end: null, breaks: [] };

async function fixture(tx: Tx) {
  const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  const employeeId = newId();
  await tx.employee.create({
    data: {
      id: employeeId,
      name: "架空の従業員",
      kind: "employee",
      birthDate: new Date("1990-01-01"),
      basePay: 300_000n,
      socialInsured: false,
      employmentInsured: false,
      taxColumn: "kou",
    },
  });
  const actor = await tx.user.create({
    data: {
      id: newId(),
      email: `${employeeId}@example.com`,
      employeeId,
      role: "employee",
      managerId: owner.id,
    },
  });
  const other = await tx.user.create({
    data: { id: newId(), email: `other-${employeeId}@example.com`, role: "employee" },
  });
  return { owner, actor, other, employeeId };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function withFixture(run: (tx: Tx, users: Fixture) => Promise<void>) {
  const rollback = new Error("rollback attendance");
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await run(tx, await fixture(tx));
        throw rollback;
      },
      { timeout: 15000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("勤怠", () => {
  it("時間単位の設定、勤務との併記、上限と取消", () =>
    withFixture(async (tx, { employeeId, actor, owner }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      await saveLeaveMonthDay(tx, owner, null, undefined, false);
      await saveWorkSettings(
        tx,
        {
          ...(await getWorkSettings(tx, owner)),
          workStartMinutes: 540,
          workEndMinutes: 1051,
          breakMinutes: 60,
        },
        owner,
      );
      await registerLeaveGrants(tx, owner, [
        { employeeId, baseOn: workDate, days: 10, source: "manual" },
      ]);
      const dates = Array.from({ length: 6 }, (_, i) => addDays(workDate, i));
      await setDayTypes(
        tx,
        { employeeId, days: dates.map((workDate) => ({ workDate, type: "workday" })) },
        owner,
      );
      const input = { kind: "paid", unit: "hour", startsOn: workDate, minutes: 120 };
      await expect(requestLeave(tx, actor, employeeId, input)).rejects.toThrow("時間単位");
      await expect(saveLeaveMonthDay(tx, actor, null, undefined, true)).rejects.toThrow("権限");
      await saveLeaveMonthDay(tx, owner, null, undefined, true);
      expect(await tx.leaveGrant.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        dayMinutes: 480,
      });
      for (const minutes of [0, 30, 90, 540])
        await expect(requestLeave(tx, actor, employeeId, { ...input, minutes })).rejects.toThrow();
      await enterWorkday(tx, {
        actor: owner,
        employeeId,
        workDate,
        after,
        expectedRevision: 0,
        reason: "勤務",
      });
      const row = await requestLeave(tx, actor, employeeId, input);
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 10,
        available: 9,
        availableMinutes: 360,
        requestedMinutes: 120,
      });
      await reviewLeaveRequest(tx, {
        actor: owner,
        decision: "approve",
        id: row.id,
        expectedRevision: 0,
      });
      expect(await tx.attendanceDay.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        leaveMinutes: 120,
        startAt: new Date(start),
      });
      await enterWorkday(tx, {
        actor: owner,
        employeeId,
        workDate,
        after,
        expectedRevision: 2,
        reason: "時刻の確認",
      });
      expect(await tx.attendanceDay.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        leaveMinutes: 120,
      });
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), workEndMinutes: 960 },
        owner,
      );
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 9,
        remainingMinutes: 300,
      });
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), workEndMinutes: 1051 },
        owner,
      );
      for (const startsOn of dates.slice(1, 5))
        await requestLeave(tx, actor, employeeId, { ...input, startsOn, minutes: 480 });
      await expect(
        requestLeave(tx, actor, employeeId, { ...input, startsOn: dates[5], minutes: 420 }),
      ).rejects.toThrow("年 5 日");
      await cancelLeaveRequest(tx, { actor: owner, id: row.id, expectedRevision: 1 }, "取消");
      expect(await tx.attendanceDay.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        leaveMinutes: 0,
        startAt: new Date(start),
      });
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 10,
        remainingMinutes: 0,
      });
    }));

  it("時間単位の年 5 日を超えることになる付与の取消を拒む", () =>
    withFixture(async (tx, { employeeId, owner }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await registerLeaveGrants(
        tx,
        owner,
        ["2026-06-01", "2026-12-01"].map((baseOn) => ({
          employeeId,
          baseOn,
          days: 10,
          source: "opening",
        })),
      );
      const hours = [
        ...Array.from({ length: 5 }, (_, i) => ({ day: addDays("2026-06-01", i), minutes: 480 })),
        { day: workDate, minutes: 60 },
      ];
      await tx.attendanceDay.createMany({
        data: hours.map(({ day, minutes }) => ({
          employeeId,
          workDate: new Date(day),
          breaks: [],
          leaveMinutes: minutes,
          leaveDayMinutes: 480,
          source: "entry",
          updatedBy: owner.id,
        })),
      });
      const grants = await tx.leaveGrant.findMany({
        where: { employeeId },
        orderBy: { baseOn: "asc" },
      });
      await expect(cancelLeaveGrant(tx, owner, grants[1]!.id, "訂正")).rejects.toThrow("年 5 日");
    }));

  it("特別休暇の有給・無給、年間上限、使用中の変更と休暇機能", () =>
    withFixture(async (tx, { employeeId, actor, owner, other }) => {
      await setCompanyFeature(tx, "attendance", false, { actor: owner.email });
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      const types = [
        { name: "慶弔", paid: true, annualLimit: 1 },
        { name: "私用", paid: false, annualLimit: null },
        { name: "予備", paid: true, annualLimit: null, active: false },
      ];
      await saveLeaveMonthDay(tx, owner, null, undefined, false, types);
      const options = (await loadOwnLeave(tx, actor, employeeId))!.specialTypes;
      expect(options.map((t) => t.name)).toEqual(expect.arrayContaining(["慶弔", "私用"]));
      expect(options.map((t) => t.name)).not.toContain("予備");
      const id = options.find((t) => t.name === "慶弔")!.id;
      await setDayTypes(
        tx,
        {
          employeeId,
          days: [
            { workDate, type: "workday" },
            { workDate: "2026-12-02", type: "workday" },
          ],
        },
        owner,
      );
      const input = { kind: "special", specialLeaveTypeId: id, startsOn: workDate };
      const row = await requestLeave(tx, actor, employeeId, input);
      await expect(
        requestLeave(tx, actor, employeeId, { ...input, startsOn: "2026-12-02" }),
      ).rejects.toThrow("上限");
      await expect(
        saveLeaveMonthDay(tx, owner, null, undefined, false, [{ ...types[0], id, paid: false }]),
      ).rejects.toThrow("無給");
      await saveLeaveMonthDay(tx, owner, null, undefined, false, [
        { ...types[0], id, active: false },
      ]);
      await reviewLeaveRequest(tx, {
        actor: owner,
        decision: "approve",
        id: row.id,
        expectedRevision: 0,
      });
      // A change to the type applies to later requests, not to the one already waiting.
      const waiting = await tx.leaveRequest.findUniqueOrThrow({ where: { id: row.id } });
      expect(waiting.status).toBe("approved");
      await saveLeaveMonthDay(tx, owner, null, undefined, false, [
        { ...types[0], id, name: "慶弔休暇", annualLimit: 3, active: false },
      ]);
      expect((await loadOwnLeave(tx, actor, employeeId))!.specialTypes).toHaveLength(1);
      await requestLeave(
        tx,
        owner,
        employeeId,
        {
          ...input,
          startsOn: "2026-12-02",
          specialLeaveTypeId: options.find((t) => t.name === "私用")!.id,
        },
        true,
      );
      const own = (await loadOwnLeave(tx, actor, employeeId))!.requests;
      expect(own).toHaveLength(2);
      for (const { id } of own)
        expect(await getLeaveRequest(tx, actor, id)).toMatchObject({ status: "approved" });
      await expect(getLeaveRequest(tx, other, own[0]!.id)).rejects.toThrow("権限");
      expect(
        await tx.attendanceDay.findMany({ where: { employeeId }, orderBy: { workDate: "asc" } }),
      ).toMatchObject([
        { leave: "special_leave", specialLeavePaid: true, specialLeaveTypeId: id },
        { leave: "special_leave", specialLeavePaid: false },
      ]);
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 0,
        available: 0,
      });
      await setCompanyFeature(tx, "paidLeave", false, { actor: owner.email });
      await expect(requestLeave(tx, actor, employeeId, input)).rejects.toThrow("有効");
    }));

  it("振替の週と区分の復元、代休の休日勤務との結び付け", () =>
    withFixture(async (tx, { employeeId, actor, owner }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", false, { actor: owner.email });
      const swap = { kind: "swap", workOn: workDate, startsOn: "2026-12-02" };
      await expect(requestLeave(tx, actor, employeeId, swap)).rejects.toThrow("勤怠");
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      await saveWorkSettings(tx, { ...(await getWorkSettings(tx, owner)), weekStart: 0 }, owner);
      await setDayTypes(
        tx,
        {
          employeeId,
          days: [
            { workDate, type: "legal_holiday" },
            { workDate: "2026-12-02", type: "workday" },
            { workDate: "2026-12-08", type: "workday" },
          ],
        },
        owner,
      );
      expect(await previewLeaveRequest(tx, actor, employeeId, swap)).not.toHaveProperty("warning");
      expect(
        await previewLeaveRequest(tx, actor, employeeId, { ...swap, startsOn: "2026-12-08" }),
      ).toMatchObject({ warning: "週の上限を超えた分は時間外になります" });
      const row = await requestLeave(tx, actor, employeeId, swap);
      await reviewLeaveRequest(tx, {
        actor: owner,
        decision: "approve",
        id: row.id,
        expectedRevision: 0,
      });
      const types = async () =>
        (
          await tx.attendanceDayOverride.findMany({
            where: { employeeId },
            orderBy: { workDate: "asc" },
          })
        ).map((o) => o.type);
      expect(await types()).toEqual(["workday", "legal_holiday", "workday"]);
      for (const day of [workDate, "2026-12-02"] as const)
        await expect(registerLeaveUse(tx, owner, employeeId, day, "paid_leave")).rejects.toThrow(
          "振替",
        );
      await expect(
        setDayTypes(tx, { employeeId, days: [{ workDate, type: "day_off" }] }, owner),
      ).rejects.toThrow("休暇");
      await cancelLeaveRequest(tx, { actor: owner, id: row.id, expectedRevision: 1 }, "取消");
      expect(await types()).toEqual(["legal_holiday", "workday", "workday"]);
      const comp = { ...swap, kind: "compensatory" };
      await expect(requestLeave(tx, actor, employeeId, comp)).rejects.toThrow("退勤");
      await enterWorkday(tx, {
        actor: owner,
        employeeId,
        workDate,
        after,
        expectedRevision: 0,
        reason: "休日勤務",
      });
      expect((await loadOwnLeave(tx, actor, employeeId))?.holidays).toEqual([workDate]);
      const request = await requestLeave(tx, actor, employeeId, comp);
      await reviewLeaveRequest(tx, {
        actor: owner,
        decision: "approve",
        id: request.id,
        expectedRevision: 0,
      });
      expect(await types()).toEqual(["legal_holiday", "workday", "workday"]);
      expect(
        await tx.attendanceDay.findFirstOrThrow({
          where: { employeeId, leave: "compensatory_leave" },
        }),
      ).toMatchObject({ workDate: new Date(comp.startsOn) });
      await expect(
        requestLeave(tx, actor, employeeId, { ...comp, startsOn: "2026-12-08" }),
      ).rejects.toThrow("休暇");
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 0,
        available: 0,
        holidays: [],
      });
      const days = await tx.attendanceDay.findMany({ where: { employeeId } });
      const holiday = days.find((d) => d.startAt)!;
      const correct = (value: typeof after | typeof noWork) =>
        enterWorkday(tx, {
          actor: owner,
          employeeId,
          workDate,
          after: value,
          expectedRevision: holiday.revision,
          reason: "時刻の確認",
        });
      await expect(correct(noWork)).rejects.toThrow("休暇");
      await correct({ ...after, end: "2026-12-01T07:00:00.000Z" });
      await cancelLeaveRequest(tx, { actor: owner, id: request.id, expectedRevision: 1 }, "取消");
      await tx.attendanceClosing.create({
        data: {
          employeeId,
          month: "2026-12",
          payMonth: "2027-01",
          closedBy: owner.id,
          startsOn: new Date("2026-12-01"),
          endsOn: new Date("2026-12-31"),
          applied: false,
          overtimeExempt: false,
          summary: {},
          days: [],
        },
      });
      expect((await loadOwnLeave(tx, actor, employeeId))?.holidays).toEqual([workDate]);
      await setDayTypes(
        tx,
        { employeeId, days: [{ workDate: "2027-01-05", type: "workday" }] },
        owner,
      );
      await expect(requestLeave(tx, actor, employeeId, comp)).rejects.toThrow("締め");
      const later = { ...comp, startsOn: "2027-01-05" };
      const next = await requestLeave(tx, owner, employeeId, later, true);
      expect(await getLeaveRequest(tx, owner, next.id)).toMatchObject({
        closed: false,
        changesFrom: "2027-01-05",
      });
      await cancelLeaveRequest(tx, { actor: owner, id: next.id, expectedRevision: 0 }, "取消");
      await expect(
        requestLeave(tx, owner, employeeId, { ...later, startsOn: "2026-11-30" }, true),
      ).rejects.toThrow("種類");
    }));

  it("勤怠オフの申請・通知・要対応と半日の取消", () =>
    withFixture(async (tx, { owner, actor, employeeId, other }) => {
      await setCompanyFeature(tx, "attendance", false, { actor: owner.email });
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await registerLeaveGrants(tx, owner, [
        { employeeId, baseOn: todayInJapan(), days: 2, source: "manual" },
      ]);
      const dates = [1, 2, 3, 4].map((n) => addDays(todayInJapan(), n));
      await setDayTypes(
        tx,
        {
          employeeId,
          days: dates.map((workDate, i) => ({ workDate, type: i === 1 ? "day_off" : "workday" })),
        },
        owner,
      );
      const input = { kind: "paid", unit: "half", startsOn: dates[0], endsOn: dates[2] };
      const preview = await previewLeaveRequest(tx, actor, employeeId, input);
      expect(preview).toEqual({ calendarDays: 3, dates: [dates[0], dates[2]], error: null });
      const original = await requestLeave(tx, actor, employeeId, input);
      expect(original).toMatchObject({ status: "pending", approverId: owner.id, revision: 0 });
      const review = {
        id: original.id,
        expectedRevision: 0,
        actor: owner,
        decision: "approve" as const,
      };
      await expect(getLeaveRequest(tx, other, original.id)).rejects.toThrow("権限");
      await expect(loadOwnLeave(tx, other, employeeId)).rejects.toThrow("権限");
      await expect(reviewLeaveRequest(tx, { ...review, actor: other })).rejects.toThrow("権限");
      await expect(reviewLeaveRequest(tx, { ...review, actor })).rejects.toThrow("権限");
      await expect(requestLeave(tx, actor, employeeId, input)).rejects.toThrow("休暇");
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 2,
        available: 1,
        planned: 0,
        requested: 1,
      });
      expect(await listPendingLeaveRequests(tx, owner.id)).toContainEqual(
        expect.objectContaining({ id: original.id }),
      );
      expect(
        (await loadActionCenter(tx, todayInJapan(), { expenseApprovalActorId: owner.id })).items,
      ).toContainEqual(
        expect.objectContaining({
          category: "payment",
          href: "/me/leave/" + original.id + "?from=actions",
        }),
      );
      expect(
        await tx.notification.findFirst({
          where: { resourceId: original.id, kind: "leave_request_requested" },
        }),
      ).toMatchObject({ recipientId: owner.id });
      const extra = { ...input, startsOn: dates[3], endsOn: dates[3], unit: "day" };
      const withdrawn = await requestLeave(tx, actor, employeeId, extra);
      expect(
        await reviewLeaveRequest(tx, { ...review, id: withdrawn.id, actor, decision: "withdraw" }),
      ).toMatchObject({ status: "withdrawn" });
      const returned = await requestLeave(tx, actor, employeeId, extra);
      await expect(
        reviewLeaveRequest(tx, { ...review, id: returned.id, decision: "return", reason: "" }),
      ).rejects.toThrow();
      expect(
        await reviewLeaveRequest(tx, {
          ...review,
          id: returned.id,
          decision: "return",
          reason: "日付を確認",
        }),
      ).toMatchObject({ status: "returned" });
      expect(await reviewLeaveRequest(tx, review)).toMatchObject({
        status: "approved",
        revision: 1,
      });
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({
        remaining: 2,
        available: 1,
        planned: 1,
        requested: 0,
      });
      expect(
        await tx.attendanceDay.count({ where: { employeeId, leave: "half_paid_leave" } }),
      ).toBe(2);
      expect(
        await tx.notification.findFirst({
          where: { resourceId: original.id, kind: "leave_request_approved" },
        }),
      ).toMatchObject({ recipientId: actor.id });
      const cancellation = await requestLeaveCancellation(tx, {
        ...review,
        actor,
        expectedRevision: 1,
      });
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({ available: 1, planned: 1 });
      await reviewLeaveRequest(tx, { ...review, id: cancellation.id });
      expect(await loadOwnLeave(tx, actor, employeeId)).toMatchObject({ available: 2, planned: 0 });
      expect(
        await tx.attendanceDay.count({ where: { employeeId, leave: null, revision: 2 } }),
      ).toBe(2);
    }));

  it("次の付与を先取りせず、期限を過ぎた登録を拒む", () =>
    withFixture(async (tx, { owner, actor, employeeId }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", false, { actor: owner.email });
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date(todayInJapan()) },
      });
      const { limit } = (await loadOwnLeave(tx, actor, employeeId))!;
      const future = addDays(limit, -1);
      await setDayTypes(tx, { employeeId, days: [{ workDate: future, type: "workday" }] }, owner);
      await expect(
        requestLeave(tx, actor, employeeId, {
          kind: "paid",
          unit: "day",
          startsOn: future,
          endsOn: future,
        }),
      ).rejects.toThrow("次の付与の後");
      await expect(
        registerLeaveUse(tx, owner, employeeId, addDays(limit, 1), "paid_leave"),
      ).rejects.toThrow("期限");
    }));

  it("勤務と重複する申請、申請時と承認時の不足、先の勤務の登録を拒む", () =>
    withFixture(async (tx, { owner, actor, employeeId }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      await registerLeaveGrants(tx, owner, [
        { employeeId, baseOn: "2026-11-01", days: 1, source: "manual" },
      ]);
      const future = addDays(todayInJapan(), 1);
      const next = addDays(todayInJapan(), 2);
      await setDayTypes(
        tx,
        {
          employeeId,
          days: [workDate, future, next].map((workDate) => ({ workDate, type: "workday" })),
        },
        owner,
      );
      const input = { kind: "paid", unit: "day", startsOn: future, endsOn: future };
      await enterWorkday(tx, {
        actor: owner,
        employeeId,
        workDate,
        after,
        expectedRevision: 0,
        reason: "勤務",
      });
      const worked = { ...input, startsOn: workDate, endsOn: workDate };
      await expect(requestLeave(tx, actor, employeeId, worked)).rejects.toThrow("勤務");
      const beside = await requestLeave(tx, actor, employeeId, { ...worked, unit: "half" });
      const review = { actor: owner, decision: "approve" as const, expectedRevision: 0 };
      await reviewLeaveRequest(tx, { ...review, id: beside.id });
      expect(
        await tx.attendanceDay.findFirstOrThrow({
          where: { employeeId, workDate: new Date(workDate) },
        }),
      ).toMatchObject({ leave: "half_paid_leave", startAt: new Date(start) });
      await cancelLeaveRequest(tx, { actor: owner, id: beside.id, expectedRevision: 1 }, "取消");
      await expect(
        enterWorkday(tx, {
          actor: owner,
          employeeId,
          workDate: future,
          after: { ...after, start: future + "T00:00:00Z", end: future + "T06:00:00Z" },
          expectedRevision: 0,
          reason: "勤務",
        }),
      ).rejects.toThrow("時刻");
      await expect(requestLeave(tx, actor, employeeId, { ...input, endsOn: next })).rejects.toThrow(
        "不足",
      );
      const row = await requestLeave(tx, actor, employeeId, input);
      await expect(
        requestLeave(tx, actor, employeeId, { ...input, startsOn: next, endsOn: next }),
      ).rejects.toThrow("不足");
      await expect(registerLeaveUse(tx, owner, employeeId, future, "paid_leave")).rejects.toThrow(
        "休暇",
      );
      await tx.leaveGrant.updateMany({ where: { employeeId }, data: { days: 0.5 } });
      await expect(
        reviewLeaveRequest(tx, {
          actor: owner,
          id: row.id,
          expectedRevision: 0,
          decision: "approve",
        }),
      ).rejects.toThrow("不足");
      expect(await tx.attendanceDay.count({ where: { employeeId, leave: "paid_leave" } })).toBe(0);
      await reviewLeaveRequest(tx, {
        actor,
        decision: "withdraw",
        id: row.id,
        expectedRevision: 0,
      });
      await registerLeaveUse(tx, owner, employeeId, future, "half_paid_leave");
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), wageClosingDay: 31 },
        owner,
      );
      const month = await listOwnMonth(tx, {
        actor,
        employeeId,
        month: future.slice(0, 7) as `${number}-${number}`,
      });
      expect(month.days.find((day) => day.workDate === future)?.source).toBeNull();
      await cancelLeaveUse(tx, owner, employeeId, future, "取消");
    }));

  it("承認された休暇を締めて給与に反映し、締めた日の取消と申請を拒む", () =>
    withFixture(async (tx, { actor, employeeId, owner }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      const day = "2026-11-30" as const;
      await tx.employee.update({ where: { id: employeeId }, data: { hiredOn: new Date(day) } });
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), wageClosingDay: 31, attendancePayMonthOffset: 1 },
        owner,
      );
      await setDayTypes(tx, { employeeId, days: [{ workDate: day, type: "workday" }] }, owner);
      await registerLeaveGrants(tx, owner, [
        { employeeId, baseOn: day, source: "manual", days: 2 },
      ]);
      const input = { kind: "paid", unit: "day", startsOn: day, endsOn: day };
      const row = await requestLeave(tx, actor, employeeId, input);
      const preview = async () =>
        (await previewAttendanceClosing(tx, { month: "2026-11", actor: owner })).employees.find(
          (r) => r.id === employeeId,
        )!;
      expect((await preview()).reasons.join()).toContain("承認待ち");
      await reviewLeaveRequest(tx, {
        actor: owner,
        id: row.id,
        expectedRevision: 0,
        decision: "approve",
      });
      const ready = await preview();
      expect(ready.summary.paidLeaveDays).toBe(1);
      await closeAttendance(tx, { month: "2026-11", employees: [ready] }, owner);
      expect(
        Number(
          (await tx.attendanceSummary.findFirstOrThrow({ where: { employeeId } })).paidLeaveDays,
        ),
      ).toBe(1);
      await expect(
        cancelLeaveRequest(tx, { actor: owner, id: row.id, expectedRevision: 1 }, "取消"),
      ).rejects.toThrow("締め");
      await expect(requestLeave(tx, actor, employeeId, input)).rejects.toThrow("締め");
    }));

  it("有給休暇の権限、勤怠対象外、休日、締めと取消", () =>
    withFixture(async (tx, { owner, actor, employeeId }) => {
      await setCompanyFeature(tx, "attendance", false, { actor: owner.email });
      await setCompanyFeature(tx, "paidLeave", false, { actor: owner.email });
      await expect(loadPaidLeave(tx, owner)).rejects.toThrow("有効");
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await expect(loadPaidLeave(tx, actor)).rejects.toThrow("権限");
      await tx.employeeWorkTerms.create({ data: { employeeId, recordsAttendance: false } });
      await setDayTypes(
        tx,
        {
          employeeId,
          days: [
            { workDate, type: "workday" },
            { workDate: "2026-12-02", type: "day_off" },
          ],
        },
        owner,
      );
      const grant = {
        employeeId,
        baseOn: "2026-11-01",
        source: "manual",
        days: 1,
        statutoryDays: 1,
      };
      await registerLeaveGrants(tx, owner, [grant]);
      await expect(registerLeaveGrants(tx, owner, [grant])).rejects.toThrow("基準日");
      const holiday = "2026-12-02";
      await registerLeaveUse(tx, owner, employeeId, holiday, "paid_leave");
      await expect(cancelLeaveUse(tx, actor, employeeId, holiday, "訂正")).rejects.toThrow("権限");
      await expect(cancelLeaveUse(tx, owner, employeeId, holiday, "")).rejects.toThrow();
      await cancelLeaveUse(tx, owner, employeeId, holiday, "訂正");
      expect(
        await tx.attendanceDay.findFirstOrThrow({
          where: { employeeId, workDate: new Date(holiday) },
        }),
      ).toMatchObject({ leave: null, revision: 2 });
      expect(
        await tx.auditLog.findFirst({
          where: { entityId: employeeId, action: "attendance_day.cancel_leave" },
        }),
      ).toMatchObject({ reason: "訂正" });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      await expect(
        registerLeaveUse(tx, owner, employeeId, "2026-12-02", "paid_leave"),
      ).rejects.toThrow("労働日");
      await registerLeaveUse(tx, owner, employeeId, workDate, "half_paid_leave");
      await tx.employeeWorkTerms.update({
        where: { employeeId },
        data: { recordsAttendance: true },
      });
      await setDayTypes(
        tx,
        { employeeId, days: [{ workDate: "2026-12-03", type: "workday" }] },
        owner,
      );
      await expect(
        requestCorrection(tx, {
          employeeId,
          workDate: "2026-12-03",
          actor,
          after: { ...noWork, leave: "paid_leave" },
          reason: "取得",
          expectedRevision: 0,
        }),
      ).rejects.toThrow("不足");
      const row = (await loadPaidLeave(tx, owner, employeeId)).rows[0]!;
      expect(row.remaining).toBe(0.5);
      await expect(cancelLeaveGrant(tx, owner, row.grants[0]!.id, "訂正")).rejects.toThrow("不足");
      await tx.attendanceClosing.create({
        data: {
          employeeId,
          month: "2026-12",
          payMonth: "2027-01",
          closedBy: owner.id,
          startsOn: new Date("2026-12-01"),
          endsOn: new Date("2026-12-31"),
          applied: false,
          overtimeExempt: false,
          summary: {},
          days: [],
        },
      });
      await expect(cancelLeaveUse(tx, owner, employeeId, workDate, "訂正")).rejects.toThrow("締め");
      await expect(
        registerLeaveUse(tx, owner, employeeId, "2026-12-03", "paid_leave"),
      ).rejects.toThrow("締め");
    }));
  it("勤怠の入力では予約した残りを使わず、前借りは申請中の日に響くと拒む", () =>
    withFixture(async (tx, { owner, actor, employeeId }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      await registerLeaveGrants(tx, owner, [
        { employeeId, baseOn: "2026-11-01", days: 1, source: "manual" },
      ]);
      const [first, second] = [1, 2].map((n) => addDays(todayInJapan(), n));
      await setDayTypes(
        tx,
        {
          employeeId,
          days: [workDate, first!, second!].map((day) => ({ workDate: day, type: "workday" })),
        },
        owner,
      );
      const enter = (leave: "paid_leave" | "half_paid_leave", expectedRevision = 0) =>
        enterWorkday(tx, {
          actor: owner,
          employeeId,
          workDate,
          after: { ...noWork, leave },
          expectedRevision,
          reason: "有給",
        });
      await registerLeaveUse(tx, owner, employeeId, first!, "half_paid_leave");
      const request = { kind: "paid", unit: "half", startsOn: second };
      const row = await requestLeave(tx, actor, employeeId, request);
      await expect(enter("paid_leave")).rejects.toThrow("前借りは休暇の画面");
      await expect(registerLeaveUse(tx, owner, employeeId, workDate, "paid_leave")).rejects.toThrow(
        "不足",
      );
      await reviewLeaveRequest(tx, {
        actor,
        decision: "withdraw",
        id: row.id,
        expectedRevision: 0,
      });
      expect(await registerLeaveUse(tx, owner, employeeId, workDate, "paid_leave")).toEqual([
        { date: first, days: 0.5 },
      ]);
      await expect(requestLeave(tx, actor, employeeId, request)).rejects.toThrow("不足");
      await cancelLeaveUse(tx, owner, employeeId, workDate, "訂正");
      await enter("half_paid_leave", 2);
    }));

  it("有給休暇がオフなら、休日の有給と退職日の訂正を今までどおり受け付ける", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      await setCompanyFeature(tx, "paidLeave", false, { actor: owner.email });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      await setDayTypes(tx, { employeeId, days: [{ workDate, type: "day_off" }] }, owner);
      await enterWorkday(tx, {
        actor: owner,
        employeeId,
        workDate,
        after: { ...noWork, leave: "paid_leave" },
        expectedRevision: 0,
        reason: "有給",
      });
      await setDayTypes(tx, { employeeId, days: [{ workDate, type: "legal_holiday" }] }, owner);
      expect(await tx.attendanceDay.count({ where: { employeeId, leave: "paid_leave" } })).toBe(1);
    }));

  it("法定の日数を下回る付与で基準日を済ませない", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date("2026-01-01") },
      });
      await tx.company.updateMany({ data: { paidLeaveMonthDay: null } });
      const base = { employeeId, baseOn: "2026-07-01", statutoryDays: 10, source: "statutory" };
      for (const input of [
        { ...base, days: 1 },
        { ...base, days: 1, source: "manual", statutoryDays: null },
      ])
        await expect(registerLeaveGrants(tx, owner, [input])).rejects.toThrow("10 日以上");
      await registerLeaveGrants(tx, owner, [
        {
          ...base,
          baseOn: "2026-01-01",
          days: 5,
          statutoryDays: 5,
          source: "manual",
          advance: true,
        },
      ]);
      const row = async () => (await loadPaidLeave(tx, owner, employeeId)).rows[0]!;
      expect((await row()).proposal).toMatchObject({ days: 10, granted: 5 });
      await expect(registerLeaveGrants(tx, owner, [{ ...base, days: 4 }])).rejects.toThrow(
        "5 日以上",
      );
      await registerLeaveGrants(tx, owner, [{ ...base, days: 5 }]);
      expect(await row()).toMatchObject({ due: false, periods: [{ start: "2026-07-01" }] });
    }));

  it("導入時の法定日数と取消、付与なしによる要対応の解消", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      await setCompanyFeature(tx, "paidLeave", true, { actor: owner.email });
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date("2025-01-01") },
      });
      await tx.company.updateMany({ data: { paidLeaveMonthDay: null } });
      await saveEmployeeWorkTerms(
        tx,
        employeeId,
        {
          startMinutes: 540,
          endMinutes: 960,
          breakMinutes: 60,
          weekdays: [1, 2, 3, 4],
          recordsAttendance: true,
        },
        owner,
      );
      const opening = {
        employeeId,
        source: "opening",
        baseOn: "2025-07-01",
        days: 12,
        openingUsed: 2,
      };
      await registerLeaveGrants(tx, owner, [opening]);
      const row = (await loadPaidLeave(tx, owner, employeeId)).rows[0]!;
      expect(row.grants[0]).toMatchObject({ statutoryDays: 7, remaining: 10 });
      expect(row.periods).toEqual([]);
      await cancelLeaveGrant(tx, owner, row.grants[0]!.id, "訂正");
      const zero = { employeeId, baseOn: "2026-07-01", days: 0, statutoryDays: 8 };
      for (const source of ["opening", "manual"])
        await expect(registerLeaveGrants(tx, owner, [{ ...zero, source }])).rejects.toThrow(
          "付与日数",
        );
      const before = await paidLeaveWork(tx, "2026-12-31");
      await registerLeaveGrants(tx, owner, [{ ...zero, source: "statutory" }]);
      const result = await paidLeaveWork(tx, "2026-12-31");
      expect(result.waiting).toBe(before.waiting - 1);
      expect("rows" in result && result.rows.find((r) => r.id === employeeId)).toMatchObject({
        remaining: 0,
        due: false,
        periods: [],
        proposal: { round: 3 },
      });
      await tx.company.updateMany({ data: { paidLeaveEnabled: false } });
      await expect(cancelLeaveUse(tx, owner, employeeId, workDate, "訂正")).rejects.toThrow("有効");
    }));
  it("未記録・承認待ち・古い版と権限を確認し、締めた日の変更を止める", () =>
    withFixture(async (tx, { owner, actor, employeeId, other }) => {
      const month = "2026-11";
      const workDate = "2026-11-30" as const;
      const day = {
        start: "2026-11-30T09:00:00+09:00",
        end: "2026-11-30T18:00:00+09:00",
        breaks: [{ start: "2026-11-30T12:00:00+09:00", end: "2026-11-30T13:00:00+09:00" }],
      };
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date(workDate) },
      });
      await saveWorkSettings(
        tx,
        {
          ...(await getWorkSettings(tx, owner)),
          wageClosingDay: 31,
          attendancePayMonthOffset: 1,
          weekdays: [1, 2, 3, 4, 5],
          legalHoliday: 0,
          publicHolidaysOff: false,
        },
        owner,
      );
      await saveCompanyHolidays(tx, [], owner);
      const viewer = await tx.user.update({ where: { id: other.id }, data: { role: "viewer" } });
      const preview = async () =>
        (await previewAttendanceClosing(tx, { month, actor: owner })).employees.find(
          (e) => e.id === employeeId,
        )!;
      const close = (row: { id: string; version: string }) =>
        closeAttendance(tx, { month, employees: [row] }, owner);
      const first = await preview();
      await expect(close(first)).rejects.toThrow("勤務の記録がありません");
      const input = {
        employeeId,
        workDate,
        after: day,
        reason: "記録漏れ",
        expectedRevision: 0,
        actor,
      };
      const pending = await requestCorrection(tx, input);
      await expect(close(first)).rejects.toThrow("内容が変わりました");
      await expect(close(await preview())).rejects.toThrow("承認待ち");
      const review = {
        id: pending.id,
        expectedRevision: 0,
        actor: owner,
        decision: "approve" as const,
      };
      await decideCorrection(tx, review);
      const ready = await preview();
      const another = await fixture(tx);
      const batch = await previewAttendanceClosing(tx, { month, actor: owner });
      const blocked = batch.employees.find((row) => row.id === another.employeeId)!;
      await expect(
        closeAttendance(tx, { month, employees: [ready, blocked] }, owner),
      ).rejects.toThrow("勤務の記録がありません");
      expect(await tx.attendanceClosing.count({ where: { employeeId } })).toBe(0);
      for (const user of [actor, viewer]) {
        await expect(previewAttendanceClosing(tx, { month, actor: user })).rejects.toThrow("権限");
        await expect(closeAttendance(tx, { month, employees: [ready] }, user)).rejects.toThrow(
          "権限",
        );
        await expect(
          setDayTypes(tx, { employeeId, days: [{ workDate, type: "day_off" }] }, user),
        ).rejects.toThrow("権限");
        await expect(loadOvertimeLimits(tx, { month, actor: user })).rejects.toThrow("権限");
        await expect(
          reopenAttendance(tx, { month, employeeIds: [employeeId], reason: "確認" }, user),
        ).rejects.toThrow("権限");
      }
      await close(ready);
      expect(
        await loadOwnAttendance(tx, { month, actor, employeeId, today: "2026-12-01" }),
      ).toMatchObject({ closed: true, days: ready.days });
      expect((await preview()).canReopen).toBe(true);
      const message = "締めた勤怠は変更できません";
      await expect(
        punch(tx, { employeeId, actor, kind: "clock_in", now: new Date(day.start) }),
      ).rejects.toThrow(message);
      await expect(
        enterWorkday(tx, { ...input, actor: owner, expectedRevision: 1 }),
      ).rejects.toThrow(message);
      await expect(requestCorrection(tx, { ...input, expectedRevision: 1 })).rejects.toThrow(
        message,
      );
      await expect(
        setDayTypes(tx, { employeeId, days: [{ workDate, type: "day_off" }] }, owner),
      ).rejects.toThrow(message);
      // Simulate a pending request left by a legacy writer.
      await tx.attendanceCorrection.update({
        where: { id: pending.id },
        data: { status: "pending" },
      });
      await expect(decideCorrection(tx, { ...review, expectedRevision: 1 })).rejects.toThrow(
        message,
      );
      expect(
        await tx.auditLog.findFirstOrThrow({
          where: { action: "attendance_closing.close", entityId: month },
          orderBy: { at: "desc" },
        }),
      ).toMatchObject({ after: { month, count: 1 } });
      await reopenAttendance(tx, { month, employeeIds: [employeeId], reason: "修正" }, owner);
      expect(await tx.attendanceSummary.count({ where: { employeeId } })).toBe(0);
      expect(await tx.attendanceClosing.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        reopenReason: "修正",
        summary: { workedMinutes: 480 },
      });
    }));

  it("CSV の置換を明示し、締め日変更の後も期間をつなぎ、新しい月から解除する", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      const month = "2026-10";
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date("2026-10-30") },
      });
      await saveCompanyHolidays(tx, [], owner);
      const settings = {
        ...(await getWorkSettings(tx, owner)),
        wageClosingDay: 31,
        attendancePayMonthOffset: 1,
        weekdays: [1, 2, 3, 4, 5],
        legalHoliday: 0,
        publicHolidaysOff: false,
      };
      await saveWorkSettings(tx, settings, owner);
      const days = [
        { workDate: "2026-10-30", type: "day_off" },
        { workDate: "2026-10-31", type: "workday" },
      ] as const;
      await setDayTypes(tx, { employeeId, days }, owner);
      await enterWorkday(tx, {
        employeeId,
        workDate: "2026-10-31",
        actor: owner,
        expectedRevision: 0,
        reason: "代休",
        after: { ...noWork, leave: "compensatory_leave" },
      });
      const csv = new TextEncoder().encode(
        "氏名,出勤日数,所定労働日数,月平均所定労働時間\n架空の従業員,20,22,160:00",
      );
      const options = { choices: { "0": employeeId } };
      const imported = await previewAttendance(tx, "2026-11", csv, options);
      const save = () =>
        saveAttendance(
          tx,
          "2026-11",
          csv,
          { ...options, confirmed: imported.version },
          { actor: owner.email },
        );
      await save();
      const preview = async (month: "2026-10" | "2026-11") =>
        (await previewAttendanceClosing(tx, { month, actor: owner })).employees.find(
          (row) => row.id === employeeId,
        )!;
      const first = await preview(month);
      expect(first.summary).toMatchObject({ absentDays: 1, scheduledDays: 22 });
      await expect(closeAttendance(tx, { month, employees: [first] }, owner)).rejects.toThrow(
        "取込済み",
      );
      await expect(
        closeAttendance(
          tx,
          { month, employees: [first], replaceImported: true, replacements: [] },
          owner,
        ),
      ).rejects.toThrow("取込済み");
      await closeAttendance(tx, { month, employees: [first], replaceImported: true }, owner);
      await expect(save()).rejects.toThrow("締めた勤怠があります");
      await saveWorkSettings(tx, { ...settings, wageClosingDay: 20 }, owner);
      const next = "2026-11";
      const period = { start: "2026-11-01", end: "2026-11-20" };
      expect(
        (await listAttendanceMonth(tx, { month: next, actor: owner })).find(
          (row) => row.employeeId === employeeId,
        )?.period,
      ).toEqual(period);
      await tx.employee.update({
        where: { id: employeeId },
        data: { leftOn: new Date("2026-11-01") },
      });
      await saveWorkSettings(
        tx,
        { ...settings, wageClosingDay: 20, attendancePayMonthOffset: 0 },
        owner,
      );
      expect((await preview(next)).reasons).toContain("同じ支給月に別の締めがあります");
      await saveWorkSettings(tx, { ...settings, wageClosingDay: 20 }, owner);
      const second = await preview(next);
      expect(second.period).toEqual(period);
      await closeAttendance(tx, { month: next, employees: [second] }, owner);
      const reopen = (month: "2026-10" | "2026-11") =>
        reopenAttendance(tx, { month, employeeIds: [employeeId], reason: "再集計" }, owner);
      await expect(reopen(month)).rejects.toThrow("いちばん新しい");
      await reopen(next);
      await reopen(month);
      await saveWorkSettings(tx, settings, owner);
      expect((await preview(next)).reasons).toContain("前の月に未締めの勤務記録があります");
    }));

  it("上限は未締めの実績と締めた控えを使い、管理監督者を除く", () =>
    withFixture(async (tx, { owner, employeeId, actor }) => {
      const month = "2026-11";
      const workDate = "2026-11-30" as const;
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date(workDate) },
      });
      const settings = {
        ...(await getWorkSettings(tx, owner)),
        wageClosingDay: 31,
        attendancePayMonthOffset: 2,
        weekdays: [1, 2, 3, 4, 5],
        legalHoliday: 0,
        publicHolidaysOff: false,
        weeklyLimitMinutes: 2640 as const,
        overtimeSpecialClause: false,
        overtimeMonthlyLimitMinutes: 60,
        overtimeYearlyLimitMinutes: 21600,
      };
      await saveWorkSettings(tx, settings, owner);
      await expect(
        saveWorkSettings(tx, { ...settings, overtimeMonthlyLimitMinutes: 2701 }, owner),
      ).rejects.toThrow("特別条項");
      await saveCompanyHolidays(tx, [], owner);
      const input = {
        employeeId,
        workDate,
        expectedRevision: 0,
        reason: "半日休暇",
        actor,
        after: {
          start: "2026-11-30T09:00:00+09:00",
          end: "2026-11-30T19:00:00+09:00",
          breaks: [{ start: "2026-11-30T12:00:00+09:00", end: "2026-11-30T13:00:00+09:00" }],
          leave: "half_paid_leave" as const,
        },
      };
      await expect(
        requestCorrection(tx, { ...input, after: { ...input.after, leave: "paid_leave" } }),
      ).rejects.toThrow();
      const request = await requestCorrection(tx, input);
      expect(request.after).toMatchObject({ leave: "half_paid_leave" });
      await decideCorrection(tx, {
        id: request.id,
        actor: owner,
        expectedRevision: 0,
        decision: "approve",
      });
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      const inbox = async (
        commentRole: "owner" | "employee" = "owner",
        today: "2026-11-30" | "2026-12-01" = "2026-12-01",
      ) => (await loadActionCenter(tx, today, { commentRole })).items;
      const open = "attendance-close:" + month;
      const overtime = "attendance-overtime:" + month;
      expect((await inbox("owner", "2026-11-30")).some((i) => i.key === open)).toBe(false);
      const earlier = await inbox("owner", "2026-11-30");
      expect(earlier.some((i) => i.key === "attendance-close:2026-10")).toBe(false);
      expect((await inbox()).filter((i) => i.key === open)).toHaveLength(1);
      expect((await inbox()).filter((i) => i.key === overtime)).toHaveLength(1);
      expect((await inbox("employee")).some((i) => i.key === open || i.key === overtime)).toBe(
        false,
      );
      await setCompanyFeature(tx, "attendance", false, { actor: owner.email });
      expect((await inbox()).some((i) => i.key === open || i.key === overtime)).toBe(false);
      const limits = async () =>
        (await loadOvertimeLimits(tx, { month, actor: owner })).find(
          (row) => row.employeeId === employeeId,
        )?.limits;
      expect(await limits()).toContainEqual({
        kind: "monthly",
        state: "near",
        minutes: 60,
        limit: 60,
      });
      const preview = await previewAttendanceClosing(tx, { month, actor: owner });
      const row = preview.employees.find((row) => row.id === employeeId)!;
      expect(row).toMatchObject({
        payMonth: "2027-01",
        automatic: false,
        summary: { attendedDays: 0.5, workedDays: 1, paidLeaveDays: 0.5 },
      });
      await closeAttendance(tx, { month, employees: [row] }, owner);
      await saveWorkSettings(tx, { ...settings, overtimeMonthlyLimitMinutes: 59 }, owner);
      expect(await limits()).toContainEqual({
        kind: "monthly",
        state: "over",
        minutes: 60,
        limit: 59,
      });
      await saveEmployeeWorkTerms(
        tx,
        employeeId,
        {
          startMinutes: null,
          endMinutes: null,
          breakMinutes: null,
          weekdays: [],
          recordsAttendance: false,
          overtimeExempt: true,
        },
        owner,
      );
      expect(
        (await listAttendanceMonth(tx, { month, actor: owner })).some(
          (r) => r.employeeId === employeeId,
        ),
      ).toBe(true);
      expect(await limits()).toContainEqual({
        kind: "monthly",
        state: "over",
        minutes: 60,
        limit: 59,
      });
    }));

  it("末日から翌日に続く勤務は翌日の区分を固定し、設定変更後も両月に一度ずつ配分する", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      const settings = {
        ...(await getWorkSettings(tx, owner)),
        wageClosingDay: 31,
        attendancePayMonthOffset: 1,
        weekdays: [1, 2, 3, 4, 5],
        legalHoliday: 2,
        publicHolidaysOff: false,
      };
      await saveWorkSettings(tx, settings, owner);
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date("2026-11-30") },
      });
      await enterWorkday(tx, {
        employeeId,
        actor: owner,
        workDate: "2026-11-30",
        expectedRevision: 0,
        reason: "夜勤",
        after: {
          start: "2026-11-30T22:00:00+09:00",
          end: "2026-12-01T02:00:00+09:00",
          breaks: [],
        },
      });
      const preview = async (month: "2026-11" | "2026-12") =>
        (await previewAttendanceClosing(tx, { month, actor: owner, employeeId })).employees[0]!;
      const first = await preview("2026-11");
      expect(first.summary).toMatchObject({
        workedMinutes: 120,
        holidayMinutes: 0,
        nightMinutes: 120,
      });
      await closeAttendance(tx, { month: "2026-11", employees: [first] }, owner);
      const before = (await preview("2026-12")).summary;
      expect(before).toMatchObject({ workedMinutes: 120, holidayMinutes: 120, nightMinutes: 120 });
      await saveWorkSettings(tx, { ...settings, legalHoliday: 0, weekdays: [2, 3, 4, 5] }, owner);
      expect((await preview("2026-12")).summary).toMatchObject({
        workedMinutes: 120,
        holidayMinutes: 120,
        nightMinutes: 120,
      });
      expect((await preview("2026-11")).summary).toEqual(first.summary);
      const change = (type: "workday" | "legal_holiday" | null) =>
        setDayTypes(tx, { employeeId, days: [{ workDate: "2026-12-01", type }] }, owner);
      await expect(change("workday")).rejects.toThrow("前の月の締めに、この日へ続く勤務があります");
      await change(null);
      await change("legal_holiday");
    }));

  it("記録を始める前の月は未締めに数えない", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      await tx.attendanceClosing.deleteMany();
      await tx.attendanceDay.deleteMany();
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), wageClosingDay: 31 },
        owner,
      );
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date("2026-09-01") },
      });
      const open = async () =>
        (await attendanceActions(tx, "2026-12-10")).find((row) => row.month === "2026-11")!.open;
      const enter = (workDate: "2026-11-30" | "2026-12-01") =>
        enterWorkday(tx, {
          employeeId,
          actor: owner,
          workDate,
          expectedRevision: 0,
          reason: "欠勤",
          after: { ...noWork, leave: "absence" },
        });
      expect(await open()).toBe(0);
      await enter("2026-12-01");
      expect(await open()).toBe(0);
      await enter("2026-11-30");
      expect(await open()).toBeGreaterThan(0);
    }));

  it("締め日変更後の未締め記録から所属月を引く", () =>
    withFixture(async (tx, { owner, employeeId }) => {
      const settings = {
        ...(await getWorkSettings(tx, owner)),
        wageClosingDay: 20,
        attendancePayMonthOffset: 1,
        weekdays: [1, 2, 3, 4, 5],
        legalHoliday: 0,
        publicHolidaysOff: false,
      };
      await saveWorkSettings(tx, settings, owner);
      await tx.employee.update({
        where: { id: employeeId },
        data: { hiredOn: new Date("2026-11-20") },
      });
      const enter = (workDate: "2026-11-20" | "2026-11-30") =>
        enterWorkday(tx, {
          employeeId,
          actor: owner,
          workDate,
          expectedRevision: 0,
          reason: "欠勤",
          after: { ...noWork, leave: "absence" },
        });
      await enter("2026-11-20");
      const preview = async (month: "2026-11" | "2027-01") =>
        (await previewAttendanceClosing(tx, { month, actor: owner, employeeId })).employees[0]!;
      await closeAttendance(tx, { month: "2026-11", employees: [await preview("2026-11")] }, owner);
      await enter("2026-11-30");
      await saveWorkSettings(tx, { ...settings, wageClosingDay: 31 }, owner);
      expect((await preview("2027-01")).prior).toEqual({ month: "2026-12", date: "2026-11-30" });
      expect(await attendanceActions(tx, "2027-03-01")).toContainEqual({
        month: "2026-12",
        date: "2026-12-31",
        open: 1,
        warnings: 0,
        over: false,
      });
    }));

  it("退勤忘れの翌朝の出勤と休憩を今日に記録する", async () => {
    await withFixture(async (tx, { employeeId, actor, other }) => {
      const input = { employeeId, actor };
      const now = new Date("2026-12-02T08:55:00+09:00");
      await punch(tx, { ...input, kind: "clock_in", now: new Date(start) });
      await expect(loadPunchClock(tx, { ...input, now, actor: other })).rejects.toThrow("権限");
      expect(await loadPunchClock(tx, { ...input, now })).toMatchObject({
        workDate,
        previousOpen: true,
        state: "working",
        recordsAttendance: true,
        next: ["break_start", "clock_out", "clock_in"],
      });
      const today = await punch(tx, { ...input, kind: "clock_in", now });
      expect(today.workDate).toBe("2026-12-02");
      const rest = await punch(tx, {
        ...input,
        kind: "break_start",
        now: new Date("2026-12-02T08:58:00+09:00"),
      });
      expect(rest.workDate).toBe(today.workDate);
      expect(
        await loadPunchClock(tx, { ...input, now: new Date("2026-12-02T08:59:00+09:00") }),
      ).toMatchObject({
        workDate: today.workDate,
        previousOpen: false,
        state: "on_break",
        day: rest.day,
        next: ["break_end"],
      });
      const own = await listOwnMonth(tx, { ...input, month: "2026-12" });
      expect(own.days.find((day) => day.workDate === workDate)?.problems).toContain(
        "missing_clock_out",
      );
    });
  });

  it("締め期間に在籍する記録対象者だけを一覧に出す", async () => {
    await withFixture(async (tx, { employeeId, owner, actor }) => {
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), wageClosingDay: 20 },
        owner,
      );
      const listed = async () =>
        (await listAttendanceMonth(tx, { actor: owner, month: "2026-12" })).some(
          (row) => row.employeeId === employeeId,
        );
      const update = (data: { hiredOn?: Date; leftOn?: Date }) =>
        tx.employee.update({ where: { id: employeeId }, data });
      await update({ hiredOn: new Date("2026-12-21") });
      expect(await listed()).toBe(false);
      await update({ hiredOn: new Date("2026-12-20") });
      expect(await listed()).toBe(true);
      await update({ hiredOn: new Date("2026-11-01"), leftOn: new Date("2026-11-20") });
      expect(await listed()).toBe(false);
      await update({ leftOn: new Date("2026-11-21") });
      expect(await listed()).toBe(true);
      await update({ leftOn: new Date("2099-01-01") });
      await saveEmployeeWorkTerms(
        tx,
        employeeId,
        {
          startMinutes: null,
          endMinutes: null,
          breakMinutes: null,
          weekdays: [],
          recordsAttendance: false,
        },
        owner,
      );
      expect(await listed()).toBe(false);
      expect(await loadPunchClock(tx, { employeeId, actor, now: new Date(start) })).toMatchObject({
        recordsAttendance: false,
        next: [],
      });
    });
  });

  it("60 秒以内でも、間に別の打刻があれば新しく記録する", async () => {
    await withFixture(async (tx, { employeeId, actor }) => {
      const at = (time: string) => new Date(`2026-12-01T${time}+09:00`);
      const input = { employeeId, actor };
      await punch(tx, { ...input, kind: "clock_in", now: at("09:00:00") });
      await punch(tx, { ...input, kind: "break_start", now: at("12:00:00") });
      await punch(tx, { ...input, kind: "break_end", now: at("12:00:20") });
      const again = await punch(tx, { ...input, kind: "break_start", now: at("12:00:40") });
      expect(again.day.breaks).toHaveLength(2);
      expect(await punch(tx, { ...input, kind: "break_start", now: at("12:00:50") })).toEqual(
        again,
      );
      expect(await tx.attendancePunch.count({ where: { employeeId } })).toBe(4);
    });
  });

  it("退勤を忘れた日があっても、翌日の勤務を直せる", async () => {
    await withFixture(async (tx, { employeeId, actor, owner }) => {
      const at = (day: string, time: string) => new Date(`${day}T${time}:00+09:00`);
      const input = { employeeId, actor };
      await punch(tx, { ...input, kind: "clock_in", now: at(workDate, "09:00") });
      const next = "2026-12-02";
      await punch(tx, { ...input, kind: "clock_in", now: at(next, "09:00") });
      const done = await punch(tx, { ...input, kind: "clock_out", now: at(next, "14:00") });
      const change = {
        employeeId,
        actor: owner,
        workDate: next,
        expectedRevision: done.revision,
        reason: "退勤の訂正",
        after: { ...done.day, end: at(next, "14:10").toISOString() },
      } as const;
      expect((await enterWorkday(tx, change)).day.end).toBe(change.after.end);
      // 前日の退勤を翌日の出勤より後にはできない。
      await expect(
        enterWorkday(tx, {
          ...change,
          workDate,
          expectedRevision: 1,
          after: {
            start: at(workDate, "09:00").toISOString(),
            end: at(next, "09:00").toISOString(),
            breaks: [],
          },
        }),
      ).resolves.toMatchObject({ workDate });
      await expect(
        enterWorkday(tx, {
          ...change,
          workDate,
          expectedRevision: 2,
          after: {
            start: at(workDate, "10:00").toISOString(),
            end: at(next, "09:30").toISOString(),
            breaks: [],
          },
        }),
      ).rejects.toThrow("重なっています");
    });
  });

  it("会社は今日の勤務中の出勤と休憩を直せて、本人は続けて打刻できる", async () => {
    await withFixture(async (tx, { employeeId, actor, owner }) => {
      const input = { employeeId, actor };
      const clocked = await punch(tx, { ...input, kind: "clock_in", now: new Date() });
      const today = clocked.workDate;
      const midnight = new Date(`${today}T00:00:00+09:00`).toISOString();
      const change = {
        employeeId,
        actor: owner,
        workDate: today,
        expectedRevision: clocked.revision,
        reason: "出勤の訂正",
        after: { start: midnight, end: null, breaks: [{ start: midnight, end: null }] },
      };
      await expect(requestCorrection(tx, { ...change, actor })).rejects.toThrow("退勤してから");
      const saved = await enterWorkday(tx, change);
      expect(saved.day).toEqual(change.after);
      expect(await loadPunchClock(tx, { ...input, now: new Date() })).toMatchObject({
        state: "on_break",
        next: ["break_end"],
      });
      await punch(tx, { ...input, kind: "break_end", now: new Date() });
      const done = await punch(tx, { ...input, kind: "clock_out", now: new Date() });
      expect(done.day.start).toBe(midnight);
      // 退勤した日と過去の日は、退勤を空にできない。
      await expect(
        enterWorkday(tx, { ...change, expectedRevision: done.revision }),
      ).rejects.toThrow("時刻を確認");
      await expect(
        enterWorkday(tx, {
          ...change,
          workDate,
          expectedRevision: 0,
          after: { start, end: null, breaks: [] },
        }),
      ).rejects.toThrow("時刻を確認");
    });
  });

  it("従業員の台帳に退職日がある経理も、会社の勤怠を扱える", async () => {
    await withFixture(async (tx, { employeeId, actor }) => {
      const left = await tx.employee.create({
        data: {
          id: newId(),
          name: "架空の退職者",
          kind: "employee",
          birthDate: new Date("1980-01-01"),
          basePay: 300_000n,
          socialInsured: false,
          employmentInsured: false,
          taxColumn: "kou",
          leftOn: new Date("2026-11-30"),
        },
      });
      const accountant = await tx.user.update({
        where: { id: actor.id },
        data: { role: "accountant", employeeId: left.id },
      });
      const all = await listAttendanceMonth(tx, { actor: accountant, month: "2026-12" });
      expect(all.some((row) => row.employeeId === employeeId)).toBe(true);
      await expect(
        enterWorkday(tx, {
          employeeId,
          workDate,
          actor: accountant,
          after,
          reason: "記録漏れ",
          expectedRevision: 0,
        }),
      ).resolves.toMatchObject({ source: "entry" });
      // 本人としての打刻は、在籍していないためできない。
      await expect(
        punch(tx, {
          employeeId: left.id,
          actor: accountant,
          kind: "clock_in",
          now: new Date(start),
        }),
      ).rejects.toThrow("対象外");
      const former = await tx.user.update({
        where: { id: actor.id },
        data: { role: "employee" },
      });
      await expect(
        loadPunchClock(tx, { employeeId: left.id, actor: former, now: new Date(start) }),
      ).rejects.toThrow("権限");
    });
  });

  it("日付をまたぐ打刻、再送、退職後の拒否と追記専用の制約", async () => {
    await withFixture(async (tx, { employeeId, actor, other }) => {
      const input = {
        employeeId,
        actor,
        kind: "clock_in" as const,
        now: new Date("2026-12-01T14:59:59Z"),
      };
      await expect(punch(tx, { ...input, actor: other })).rejects.toThrow("権限");
      const first = await punch(tx, input);
      expect(await punch(tx, { ...input, now: new Date("2026-12-01T15:00:59Z") })).toEqual(first);
      const done = await punch(tx, {
        ...input,
        kind: "clock_out",
        now: new Date("2026-12-01T17:00:00Z"),
      });
      expect(done).toMatchObject({ workDate, revision: 2 });
      expect(await tx.attendancePunch.count({ where: { employeeId } })).toBe(2);
      await tx.employee.update({ where: { id: employeeId }, data: { leftOn: new Date(workDate) } });
      await expect(punch(tx, { ...input, now: new Date("2026-12-02T01:00:00Z") })).rejects.toThrow(
        "権限",
      );
      await expect(
        tx.attendancePunch.update({ where: { id: first.id }, data: { kind: "clock_out" } }),
      ).rejects.toThrow("append-only");
    });
  });

  it("担当の申請と対象日のみを開き、承認時の版を確認する", async () => {
    await withFixture(async (tx, { employeeId, actor, owner, other }) => {
      const input = { employeeId, workDate, actor, after, reason: "打刻漏れ", expectedRevision: 0 };
      const count = (await countOpenFeatureWork(tx)).attendance;
      const row = await requestCorrection(tx, input);
      expect((await countOpenFeatureWork(tx)).attendance).toBe(count + 1);
      const review = {
        id: row.id,
        expectedRevision: row.revision,
        actor: owner,
        decision: "approve" as const,
      };
      expect(row).toMatchObject({ status: "pending", approverId: owner.id, dayRevision: 0 });
      await expect(requestCorrection(tx, input)).rejects.toThrow("承認待ち");
      await expect(decideCorrection(tx, { ...review, actor: other })).rejects.toThrow("権限");
      await expect(getAttendanceCorrection(tx, row.id, other)).rejects.toThrow("権限");
      expect(await getAttendanceCorrection(tx, row.id, owner)).toMatchObject({
        currentRevision: 0,
      });
      expect(await listPendingCorrections(tx, owner.id)).toContainEqual(
        expect.objectContaining({ id: row.id }),
      );
      await setCompanyFeature(tx, "attendance", true, { actor: owner.email });
      const inbox = await loadActionCenter(tx, workDate, { expenseApprovalActorId: owner.id });
      expect(
        inbox.items.some(
          (item) =>
            item.category === "payment" &&
            item.href === `/me/attendance/corrections/${row.id}?from=actions`,
        ),
      ).toBe(true);
      await punch(tx, { employeeId, actor, kind: "clock_in", now: new Date(start) });
      await expect(decideCorrection(tx, review)).rejects.toThrow("勤務が変わりました");
      expect(await withdrawCorrection(tx, { ...review, actor })).toMatchObject({
        status: "withdrawn",
      });
      const second = await requestCorrection(tx, { ...input, expectedRevision: 1 });
      const decision = { ...review, id: second.id };
      await expect(decideCorrection(tx, { ...decision, expectedRevision: 1 })).rejects.toThrow(
        "勤務が変わりました",
      );
      expect(await decideCorrection(tx, decision)).toMatchObject({
        status: "approved",
        revision: 1,
      });
      const day = await tx.attendanceDay.findFirstOrThrow({ where: { employeeId } });
      expect(day).toMatchObject({ source: "correction", revision: 2, endAt: new Date(end) });
      const notice = await tx.notification.findFirstOrThrow({
        where: { resourceId: second.id, kind: "attendance_correction_approved" },
      });
      expect(notice).toMatchObject({ recipientId: actor.id, detail: null });
    });
  });

  it("差戻しと勤務なしを記録し、権限と設定を反映する", async () => {
    await withFixture(async (tx, { employeeId, actor, owner, other }) => {
      const settings = await getWorkSettings(tx, owner);
      await saveWorkSettings(tx, { ...settings, wageClosingDay: 20 }, owner);
      await saveCompanyHolidays(tx, [{ date: workDate, name: "会社休日" }], owner);
      const input = { employeeId, workDate, actor, after, reason: "記録漏れ", expectedRevision: 0 };
      await expect(enterWorkday(tx, input)).rejects.toThrow("権限");
      const row = await requestCorrection(tx, input);
      const review = { id: row.id, expectedRevision: 0, actor: owner, decision: "return" as const };
      await expect(decideCorrection(tx, { ...review, reason: " " })).rejects.toThrow("理由");
      expect(await decideCorrection(tx, { ...review, reason: "日付を確認" })).toMatchObject({
        status: "returned",
      });
      expect(await getAttendanceCorrection(tx, row.id, actor)).toMatchObject({
        editMonth: "2026-12",
        reason: input.reason,
        after,
      });
      expect(
        (await listOwnMonth(tx, { employeeId, actor, month: "2026-12" })).days.find(
          (day) => day.workDate === workDate,
        )?.corrections[0],
      ).toMatchObject({ dayRevision: 0, status: "returned" });
      await enterWorkday(tx, { ...input, actor: owner, after: noWork });
      expect((await getAttendanceCorrection(tx, row.id, actor)).editMonth).toBeUndefined();
      const own = await listOwnMonth(tx, { employeeId, actor, month: "2026-12" });
      expect(own.days.find((day) => day.workDate === workDate)).toMatchObject({
        scheduled: false,
        source: "entry",
        revision: 1,
        day: noWork,
      });
      await expect(
        listOwnMonth(tx, { employeeId, actor: other, month: "2026-12" }),
      ).rejects.toThrow("権限");
      await expect(listAttendanceMonth(tx, { actor, month: "2026-12" })).rejects.toThrow("権限");
      const all = await listAttendanceMonth(tx, { actor: owner, month: "2026-12" });
      expect(all.find((item) => item.employeeId === employeeId)).not.toHaveProperty("basePay");
      await saveEmployeeWorkTerms(
        tx,
        employeeId,
        {
          startMinutes: null,
          endMinutes: null,
          breakMinutes: null,
          weekdays: [],
          recordsAttendance: false,
        },
        owner,
      );
      await expect(
        punch(tx, { employeeId, actor, now: new Date(start), kind: "clock_in" }),
      ).rejects.toThrow("対象外");
    });
  });

  it("ほかの承認者がいない経理の申請は承認を省いて勤務に反映する", async () => {
    await withFixture(async (tx, { employeeId, actor }) => {
      await tx.user.updateMany({ where: { role: "owner" }, data: { isActive: false } });
      const accountant = await tx.user.update({
        where: { id: actor.id },
        data: { role: "accountant", managerId: null },
      });
      const row = await requestCorrection(tx, {
        employeeId,
        workDate,
        actor: accountant,
        after,
        reason: "記録漏れ",
        expectedRevision: 0,
      });
      expect(row).toMatchObject({ status: "approved", approvalSkipped: true, approverId: null });
      expect(await tx.attendanceDay.findFirstOrThrow({ where: { employeeId } })).toMatchObject({
        source: "correction",
        revision: 1,
      });
      expect(await tx.notification.count({ where: { resourceId: row.id } })).toBe(0);
    });
  });

  it("閲覧の役割では本人の打刻も会社の一覧も利用できない", async () => {
    await withFixture(async (tx, { employeeId, actor }) => {
      const viewer = await tx.user.update({ where: { id: actor.id }, data: { role: "viewer" } });
      await expect(
        punch(tx, { employeeId, actor: viewer, now: new Date(start), kind: "clock_in" }),
      ).rejects.toThrow("権限");
      await expect(listAttendanceMonth(tx, { actor: viewer, month: "2026-12" })).rejects.toThrow(
        "権限",
      );
      await expect(
        listOwnMonth(tx, { employeeId, actor: viewer, month: "2026-12" }),
      ).rejects.toThrow("権限");
    });
  });
});
