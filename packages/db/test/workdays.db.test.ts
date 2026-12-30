import { describe, expect, it } from "vitest";
import {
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
      const row = await requestCorrection(tx, input);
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
