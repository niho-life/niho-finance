// Requires features: calendar customers attendance contracts books payroll
import { addDays, addMonthsClamped } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  CALENDAR_SOURCES,
  getCalendarFeed,
  issueCalendarFeed,
  newId,
  readCalendarFeed,
  revokeCalendarFeed,
  setCompanyFeature,
  todayInJapan,
  toDbDate,
  updateCalendarFeed,
  type Db,
} from "../src";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";

// Keep the ten-minute read interval within one Japan calendar day.
const today = todayInJapan();
const day = toDbDate(today);
const now = new Date(day.getTime() + 3 * 60 * 60 * 1000);

async function fixture(db: Db) {
  const owner = await db.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
  const options = { actor: owner.email };
  for (const key of ["calendar", "customers", "paidLeave", "contracts", "payroll"] as const)
    await setCompanyFeature(db, key, true, options);
  const employee = await db.employee.create({
    data: {
      id: newId(),
      name: "架空の本人",
      kind: "employee",
      basePay: 0n,
      socialInsured: false,
      employmentInsured: false,
      taxColumn: "kou",
      birthDate: new Date("1990-01-01T00:00:00Z"),
    },
  });
  const user = await db.user.create({
    data: {
      id: newId(),
      email: newId() + "@example.invalid",
      role: "accountant",
      employeeId: employee.id,
      customerAccess: true,
      payrollAccess: true,
    },
  });
  const other = await db.employee.create({
    data: {
      id: newId(),
      name: "架空の同僚",
      kind: "employee",
      basePay: 0n,
      socialInsured: false,
      employmentInsured: false,
      taxColumn: "kou",
      birthDate: new Date("1990-01-01T00:00:00Z"),
    },
  });
  const customer = await db.customer.create({
    data: {
      id: newId(),
      name: "架空の顧客",
      kind: "company",
      searchText: "架空",
      createdById: owner.id,
    },
  });
  const task = async (dueOn: Date, assigneeId = user.id, doneAt?: Date) =>
    db.customerTask.create({
      data: {
        id: newId(),
        customerId: customer.id,
        content: "非公開の連絡",
        dueOn,
        assigneeId,
        createdById: owner.id,
        doneAt,
        doneById: doneAt && owner.id,
      },
    });
  const first = await task(toDbDate(addDays(today, -90)));
  const last = await task(toDbDate(addMonthsClamped(today, 12)));
  const outside = await task(toDbDate(addDays(today, -91)));
  const future = await task(toDbDate(addDays(addMonthsClamped(today, 12), 1)));
  const completed = await task(day, user.id, now);
  const unassigned = await task(day, owner.id);
  const leave = async (employeeId: string, status: "approved" | "cancelled") =>
    db.leaveRequest.create({
      data: {
        id: newId(),
        employeeId,
        status,
        requestedBy: user.id,
        approvalSkipped: true,
        reason: "非公開の理由",
        kind: "paid",
        unit: "hour",
        dayMinutes: 480,
        minutes: 120,
        startsOn: day,
        endsOn: day,
        dates: [day],
        history: [],
      },
    });
  const own = await leave(employee.id, "approved");
  const team = await leave(other.id, "approved");
  const cancelled = await leave(employee.id, "cancelled");
  const workOn = toDbDate(addDays(today, 1));
  const rest = toDbDate(addDays(today, 2));
  const compensatory = await db.leaveRequest.create({
    data: {
      id: newId(),
      employeeId: employee.id,
      status: "approved",
      requestedBy: user.id,
      approvalSkipped: true,
      kind: "compensatory",
      unit: "day",
      dayMinutes: 480,
      minutes: 0,
      startsOn: workOn,
      endsOn: rest,
      dates: [workOn, rest],
      workOn,
      history: [],
    },
  });
  const contract = async (assigneeId: string, endedOn?: Date) =>
    db.contract.create({
      data: {
        id: newId(),
        title: "架空の契約",
        counterparty: "架空の相手",
        kind: "nda",
        renewal: "none",
        endsOn: toDbDate(addDays(today, 10)),
        endedOn,
        assigneeId,
        createdById: owner.id,
      },
    });
  const assigned = await contract(user.id);
  const another = await contract(owner.id);
  const ended = await contract(user.id, day);
  const deadline = async (ruleKey: string, completedAt?: Date) =>
    db.calendarItem.create({
      data: {
        id: newId(),
        kind: "filing",
        title: "架空の届出",
        note: "非公開の備考",
        dueDate: day,
        ruleKey,
        completedAt,
      },
    });
  const filing = await deadline("fictional." + newId());
  const payroll = await deadline("payroll.bonus_report." + newId());
  const done = await deadline("fictional." + newId(), now);
  return {
    db,
    user,
    employee,
    options,
    first,
    last,
    outside,
    future,
    completed,
    unassigned,
    own,
    team,
    cancelled,
    compensatory,
    workOn,
    assigned,
    another,
    ended,
    filing,
    payroll,
    done,
  };
}

async function withFixture(check: (data: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const rollback = new Error("rollback");
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        await check(await fixture(tx));
        throw rollback;
      },
      { timeout: 30_000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("カレンダー購読", () => {
  it("鍵の全文を保存せず、再発行と停止で以前の鍵を断る", async () => {
    await withFixture(async ({ db, user, options }) => {
      const input = { sources: [...CALENDAR_SOURCES], withNames: false };
      const { token } = await issueCalendarFeed(db, user, input);
      expect(token).toMatch(/^[a-zA-Z0-9_-]{43}$/);
      const row = await db.calendarFeed.findUniqueOrThrow({ where: { userId: user.id } });
      expect(row.tokenHash).toMatch(/^[a-f0-9]{64}$/);
      const logs = await db.auditLog.findMany({
        where: { entity: "calendar_feed", entityId: user.id },
      });
      expect(logs).toHaveLength(1);
      expect(JSON.stringify([row, logs])).not.toContain(token);
      expect(await readCalendarFeed(db, "bad", now)).toBeNull();
      const first = await readCalendarFeed(db, token, now);
      expect(first?.body).not.toContain("架空の顧客");
      expect(first?.body).toContain("届出期限");
      expect(first?.body).not.toContain("架空の届出");
      expect(await readCalendarFeed(db, token, new Date(+now + 599_999))).toEqual(first);
      expect((await getCalendarFeed(db, user)).feed?.lastReadAt).toEqual(now);
      const later = new Date(+now + 600_000);
      expect(await readCalendarFeed(db, token, later)).toEqual(first);
      expect((await getCalendarFeed(db, user)).feed?.lastReadAt).toEqual(later);
      const next = await issueCalendarFeed(db, user, input);
      expect(await readCalendarFeed(db, token, now)).toBeNull();
      await setCompanyFeature(db, "calendar", false, options);
      expect(await readCalendarFeed(db, next.token, now)).toBeNull();
      await setCompanyFeature(db, "calendar", true, options);
      expect(await readCalendarFeed(db, next.token, now)).not.toBeNull();
      await revokeCalendarFeed(db, user);
      expect(await readCalendarFeed(db, next.token, now)).toBeNull();
      expect((await getCalendarFeed(db, user)).feed).toBeNull();
    });
  });

  it("担当・承認・期限と日付の範囲を守り、権限を毎回読み直す", async () => {
    await withFixture(
      async ({
        db,
        user,
        employee,
        first,
        last,
        outside,
        future,
        completed,
        unassigned,
        own,
        team,
        cancelled,
        compensatory,
        workOn,
        assigned,
        another,
        ended,
        filing,
        payroll,
        done,
      }) => {
        const { token } = await issueCalendarFeed(db, user, {
          sources: [...CALENDAR_SOURCES],
          withNames: true,
        });
        const body = async () =>
          (await readCalendarFeed(db, token, now))!.body.replaceAll("\r\n ", "");
        const all = await body();
        for (const row of [first, last, own, team, assigned, another, filing, payroll])
          expect(all).toContain(row.id);
        for (const row of [outside, future, completed, unassigned, cancelled, ended, done])
          expect(all).not.toContain(row.id);
        expect(all).toContain("休暇 2 時間");
        expect(all).toContain(compensatory.id);
        expect(all).not.toContain(
          "leave-" + compensatory.id + "-" + workOn.toISOString().slice(0, 10),
        );
        expect(all).toContain("休暇 架空の同僚");
        expect(all).not.toContain("架空の本人");
        expect(all).not.toContain("非公開");
        expect(all).toContain("架空の顧客");
        expect(all).toContain("架空の契約");
        expect(all).toContain("届出期限 架空の届出");
        await db.user.update({ where: { id: user.id }, data: { payrollAccess: false } });
        expect(await body()).not.toContain(payroll.id);
        await db.user.update({
          where: { id: user.id },
          data: { role: "employee", customerAccess: false },
        });
        const restricted = await body();
        expect(restricted).not.toContain("架空の届出");
        for (const row of [first, last, team, another, filing, payroll])
          expect(restricted).not.toContain(row.id);
        expect(restricted).toContain(own.id);
        expect(restricted).toContain(assigned.id);
        await updateCalendarFeed(db, user, { sources: ["contracts"], withNames: false });
        expect(await body()).not.toContain(own.id);
        expect(await body()).not.toContain("架空の契約");
        await db.user.update({ where: { id: user.id }, data: { isActive: false } });
        expect(await readCalendarFeed(db, token, now)).toBeNull();
        await db.user.update({ where: { id: user.id }, data: { isActive: true } });
        await db.employee.update({
          where: { id: employee.id },
          data: { leftOn: toDbDate(addDays(today, -1)) },
        });
        expect(await readCalendarFeed(db, token, now)).toBeNull();
      },
    );
  });
});
