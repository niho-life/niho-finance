import { describe, expect, it } from "vitest";
import {
  countOpenFeatureWork,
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
      const inbox = await loadActionCenter(tx, workDate, { expenseApprovalActorId: owner.id });
      expect(inbox.items.some((item) => item.href === `/me/attendance/corrections/${row.id}`)).toBe(
        true,
      );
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
      await enterWorkday(tx, { ...input, actor: owner, after: noWork });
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
