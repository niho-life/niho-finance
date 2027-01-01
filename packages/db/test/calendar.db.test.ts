// Requires features: books
import { addDays, type CalendarDate } from "@niho-finance/ledger";
import { Prisma, type CalendarItem, type PrismaClient } from "../src/prisma";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildCalendarItems,
  completeCalendarItem,
  createEmployee,
  fromDbDate,
  getCompany,
  listAuditLog,
  listCalendarItems,
  listFiscalYears,
  loadOpenCalendarItems,
  markFilingDeadline,
  markCalendarItemsNotified,
  reopenCalendarItem,
  saveElectronicBooksNotice,
  SettingsError,
  syncCalendarItems,
  toDbDate,
  loadActionCenter,
  newId,
} from "../src";
import { ASSESSMENT_KEY } from "../src/calendar-visibility";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "system";
/** Who completes and reopens on the calendar screen (the Server Action's actor). */
const owner = "owner@example.com";

describe.skipIf(!hasTestDatabase)("calendar items from the fiscal years", () => {
  let prisma: PrismaClient;
  let seeded: CalendarItem[];

  beforeAll(async () => {
    prisma = testPrisma();
    // Another file may have run the sync first (the files' order is vitest's): start from the
    // seed's items.
    await prisma.calendarItem.deleteMany({
      where: {
        fiscalYearId: { not: null },
        ruleKey: { not: null },
        NOT: { ruleKey: "annual.tax-return", fiscalYear: { no: 1 } },
      },
    });
    seeded = await prisma.calendarItem.findMany();
  });

  // The test database is shared by the files (others read the calendar for the home): leave the
  // calendar as the seed made it. calendar_item has no ledger guard; the audit rows stay.
  afterAll(async () => {
    if (!seeded) return;
    await prisma.calendarItem.deleteMany({ where: { id: { notIn: seeded.map((row) => row.id) } } });
    for (const { id, createdAt: _createdAt, updatedAt: _updatedAt, ...row } of seeded) {
      await prisma.calendarItem.update({ where: { id }, data: row });
    }
  });

  async function expectedCount(): Promise<number> {
    const company = await getCompany(prisma);
    if (!company) throw new Error("not seeded");
    let count = 0;
    for (const fiscalYear of await listFiscalYears(prisma)) {
      count += buildCalendarItems({ company: { foundedOn: company.foundedOn }, fiscalYear }).length;
    }
    return count;
  }

  async function ruleItem(ruleKey: string) {
    if (ruleKey === "founding.social-insurance-application") {
      return prisma.calendarItem.findFirstOrThrow({ where: { ruleKey } });
    }
    const fiscalYear = await prisma.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
    return prisma.calendarItem.findUniqueOrThrow({
      where: { fiscalYearId_ruleKey: { fiscalYearId: fiscalYear.id, ruleKey } },
    });
  }

  it("creates the items of every fiscal year once, with an audit entry each", async () => {
    // The seed already holds 第 1 期's annual.tax-return exactly as the rule gives it.
    const seeded = await ruleItem("annual.tax-return");
    const expected = (await expectedCount()) - 1;
    const auditBefore = await prisma.auditLog.count({ where: { action: "calendar_item.create" } });
    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: expected,
      updated: 0,
      removed: 0,
    });
    expect(await prisma.auditLog.count({ where: { action: "calendar_item.create" } })).toBe(
      auditBefore + expected,
    );
    // The seeded item is recognised by its rule key: kept, not duplicated.
    expect(
      await prisma.calendarItem.count({
        where: { fiscalYearId: seeded.fiscalYearId, ruleKey: "annual.tax-return" },
      }),
    ).toBe(1);
    expect((await ruleItem("annual.tax-return")).id).toBe(seeded.id);

    const blueReturn = await ruleItem("founding.blue-return-application");
    // Seed: founded 2026-11-02 → 3 months later 2027-02-02, the day before.
    expect(fromDbDate(blueReturn.dueDate)).toBe("2027-02-01");
    expect(blueReturn.kind).toBe("filing");
    expect(blueReturn.note).toBe("少額減価償却資産の特例の前提。最優先");
  });

  it("moves the new social insurance application to the earliest qualification date", async () => {
    const rollback = new Error("rollback fictional insured employees");
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.employee.updateMany({
          data: { socialInsured: false, insuredFrom: null, healthSmr: null, pensionSmr: null },
        });
        const input = {
          birthDate: "1990-01-01",
          hiredOn: "2026-12-15",
          basePay: 300_000n,
          commuteAllowance: 0n,
          socialInsured: true,
          insuredFrom: "2026-12-15",
          healthSmr: 300_000n,
          pensionSmr: 300_000n,
          employmentInsured: false,
          taxColumn: "kou" as const,
          dependents: 0,
          residentTax: 0n,
        };
        await createEmployee(tx, { ...input, name: "架空 従業員", kind: "employee" }, { actor });
        const second = await createEmployee(
          tx,
          {
            ...input,
            name: "架空 従業員 二人目",
            kind: "employee",
            hiredOn: "2026-12-01",
            insuredFrom: "2026-12-01",
          },
          { actor },
        );
        await syncCalendarItems(tx, { actor });
        const row = await tx.calendarItem.findFirstOrThrow({
          where: { ruleKey: "founding.social-insurance-application" },
        });
        expect(fromDbDate(row.dueDate)).toBe("2026-12-06");
        const employeeFiling = await tx.calendarItem.findFirstOrThrow({
          where: {
            fiscalYearId: null,
            ruleKey: `payroll.hire.${second.employee.id}.social_insurance`,
          },
        });
        expect(fromDbDate(employeeFiling.dueDate)).toBe("2026-12-06");
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("keeps the application deadline visible before its fiscal year exists", async () => {
    const rollback = new Error("rollback future social-insurance deadline");
    await expect(
      prisma.$transaction(async (tx) => {
        const years = await listFiscalYears(tx);
        const firstYear = years[0];
        // Other files leave years whose numbers do not follow their dates.
        const lastYear = [...years].sort((a, b) => a.endDate.localeCompare(b.endDate)).at(-1);
        const company = await getCompany(tx);
        if (!firstYear || !lastYear || !company) throw new Error("not seeded");
        const insuredOn = addDays(lastYear.endDate, 1);
        const key = "founding.social-insurance-application";
        await tx.employee.updateMany({
          data: { socialInsured: false, insuredFrom: null, healthSmr: null, pensionSmr: null },
        });
        await tx.calendarItem.deleteMany({ where: { ruleKey: key } });
        await tx.calendarItem.create({
          data: {
            id: "calendar-test-social-insurance-future",
            fiscalYearId: firstYear.id,
            ruleKey: key,
            kind: "filing",
            title: "健康保険・厚生年金 新規適用届（年金事務所）",
            dueDate: toDbDate(addDays(company.foundedOn, 5)),
            note: "役員報酬を払う場合",
          },
        });
        await createEmployee(
          tx,
          {
            name: "架空 従業員",
            kind: "employee",
            birthDate: "1990-01-01",
            hiredOn: insuredOn,
            basePay: 300_000n,
            commuteAllowance: 0n,
            socialInsured: true,
            insuredFrom: insuredOn,
            healthSmr: 300_000n,
            pensionSmr: 300_000n,
            employmentInsured: false,
            taxColumn: "kou",
            dependents: 0,
            residentTax: 0n,
          },
          { actor },
        );

        await syncCalendarItems(tx, { actor });
        const item = await tx.calendarItem.findFirstOrThrow({ where: { ruleKey: key } });
        expect(item.fiscalYearId).toBeNull();
        expect(fromDbDate(item.dueDate)).toBe(addDays(insuredOn, 5));
        expect((await loadOpenCalendarItems(tx)).some(({ id }) => id === item.id)).toBe(true);
        const outside = (await listCalendarItems(tx)).find((group) => group.fiscalYear === null);
        expect(outside?.open.some(({ id }) => id === item.id)).toBe(true);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("does not create a second application after its completed deadline moves periods", async () => {
    const rollback = new Error("rollback completed social-insurance filing");
    await expect(
      prisma.$transaction(async (tx) => {
        const years = await listFiscalYears(tx);
        const firstYear = years[0];
        const lastYear = years.at(-1);
        if (!firstYear || !lastYear) throw new Error("not seeded");
        const nextStart = addDays(lastYear.endDate, 1);
        await createFiscalYear(tx, {
          no: lastYear.no + 1,
          startDate: nextStart,
          endDate: addDays(nextStart, 364),
        });
        await tx.employee.updateMany({
          data: { socialInsured: false, insuredFrom: null, healthSmr: null, pensionSmr: null },
        });
        const key = "founding.social-insurance-application";
        await tx.calendarItem.deleteMany({ where: { ruleKey: key } });
        const firstInsuredOn = addDays(firstYear.startDate, 1);
        const employee = await createEmployee(
          tx,
          {
            name: "架空 従業員",
            kind: "employee",
            birthDate: "1990-01-01",
            hiredOn: firstInsuredOn,
            basePay: 300_000n,
            commuteAllowance: 0n,
            socialInsured: true,
            insuredFrom: firstInsuredOn,
            healthSmr: 300_000n,
            pensionSmr: 300_000n,
            employmentInsured: false,
            taxColumn: "kou",
            dependents: 0,
            residentTax: 0n,
          },
          { actor },
        );
        await syncCalendarItems(tx, { actor });
        const item = await tx.calendarItem.findFirstOrThrow({ where: { ruleKey: key } });
        await tx.calendarItem.update({
          where: { id: item.id },
          data: { fiscalYearId: firstYear.id },
        });
        const completedAt = new Date("2026-11-20T00:00:00Z");
        await tx.calendarItem.update({
          where: { id: item.id },
          data: { completedAt, completedBy: owner },
        });
        await tx.employee.update({
          where: { id: employee.employee.id },
          data: { insuredFrom: toDbDate(nextStart) },
        });

        await syncCalendarItems(tx, { actor });
        expect(await tx.calendarItem.count({ where: { ruleKey: key } })).toBe(1);
        const preserved = await tx.calendarItem.findFirstOrThrow({ where: { ruleKey: key } });
        expect(preserved).toMatchObject({ id: item.id, completedAt, completedBy: owner });
        expect(fromDbDate(preserved.dueDate)).toBe(addDays(firstInsuredOn, 5));
        expect((await loadOpenCalendarItems(tx)).some(({ ruleKey }) => ruleKey === key)).toBe(
          false,
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("refreshes a pre-existing open founding deadline and preserves a completed filing", async () => {
    const registration = await ruleItem("founding.establishment-notice-tax-office");
    const bonus = await ruleItem("founding.prescheduled-salary-notice");
    const oldDate = toDbDate("2027-01-02");
    const completedAt = new Date("2026-11-20T00:00:00Z");
    const rollback = new Error("restore the seeded state");
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.calendarItem.update({
          where: { id: registration.id },
          data: { dueDate: oldDate },
        });
        await tx.calendarItem.update({
          where: { id: bonus.id },
          data: { dueDate: oldDate, completedAt },
        });
        expect(await syncCalendarItems(tx, { actor })).toEqual({
          created: 0,
          updated: 1,
          removed: 0,
        });
        const [actual, preserved] = await Promise.all([
          tx.calendarItem.findUniqueOrThrow({ where: { id: registration.id } }),
          tx.calendarItem.findUniqueOrThrow({ where: { id: bonus.id } }),
        ]);
        expect(fromDbDate(actual.dueDate)).toBe("2027-01-01");
        expect(preserved).toMatchObject({ dueDate: oldDate, completedAt });
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("changes nothing on the next run", async () => {
    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: 0,
      updated: 0,
      removed: 0,
    });
  });

  it("removes all reminders after recording a filing or opting out", async () => {
    const key = "annual.electronic-books-notice";
    const rollback = new Error("restore the seeded state");
    await expect(
      prisma.$transaction(async (tx) => {
        expect(await tx.calendarItem.count({ where: { ruleKey: key } })).toBeGreaterThan(0);
        expect(
          (await listCalendarItems(tx))
            .flatMap((year) => year.open)
            .some((row) => row.managedBy === "company"),
        ).toBe(true);
        const company = await getCompany(tx);
        if (!company) throw new Error("not seeded");
        await saveElectronicBooksNotice(
          tx,
          { status: "filed", filedOn: company.foundedOn },
          { actor: owner },
        );
        expect(await tx.calendarItem.count({ where: { ruleKey: key } })).toBe(0);
        expect((await getCompany(tx))?.electronicBooksNoticeFiledOn).toBe(company.foundedOn);
        await saveElectronicBooksNotice(tx, { status: "pending" }, { actor: owner });
        expect(await tx.calendarItem.count({ where: { ruleKey: key } })).toBeGreaterThan(0);
        await saveElectronicBooksNotice(tx, { status: "opted-out" }, { actor: owner });
        expect(await tx.calendarItem.count({ where: { ruleKey: key } })).toBe(0);
        expect((await getCompany(tx))?.electronicBooksNoticeOptedOut).toBe(true);
        expect(
          await tx.auditLog.count({
            where: { action: "company.electronic_books_notice", actor: owner },
          }),
        ).toBe(3);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("puts an open item back on the rule's date, and leaves a completed one alone", async () => {
    const open = await ruleItem("annual.tax-return");
    const completed = await ruleItem("founding.blue-return-application");
    await prisma.calendarItem.update({
      where: { id: open.id },
      data: { dueDate: toDbDate("2027-05-01") },
    });
    await prisma.calendarItem.update({
      where: { id: completed.id },
      data: {
        dueDate: toDbDate("2027-06-01"),
        completedAt: new Date("2027-06-01T03:00:00Z"),
        completedBy: "owner@example.com",
      },
    });

    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: 0,
      updated: 1,
      removed: 0,
    });
    expect(fromDbDate((await ruleItem("annual.tax-return")).dueDate)).toBe(
      fromDbDate(open.dueDate),
    );
    expect(fromDbDate((await ruleItem("founding.blue-return-application")).dueDate)).toBe(
      "2027-06-01",
    );

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "calendar_item.update", entityId: open.id },
      orderBy: { at: "desc" },
    });
    expect(audit.actor).toBe(actor);
    expect(audit.before).toMatchObject({ dueDate: "2027-05-01T00:00:00.000Z" });
    expect(audit.after).toMatchObject({ dueDate: open.dueDate.toISOString() });
  });

  it("clears a manually completed approval when statement settings are missing", async () => {
    const year = await prisma.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
    const item = await ruleItem("annual.shareholders-meeting");
    const completedAt = new Date("2026-11-20T00:00:00Z");
    const rollback = new Error("restore approval and statement settings");
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.fiscalYear.update({
          where: { id: year.id },
          data: { statementSettings: Prisma.DbNull },
        });
        await tx.calendarItem.update({
          where: { id: item.id },
          data: { completedAt, completedBy: owner },
        });

        expect(await syncCalendarItems(tx, { actor })).toMatchObject({ updated: 1 });
        expect(await tx.calendarItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({
          completedAt: null,
          completedBy: null,
        });
        expect(
          await tx.auditLog.count({
            where: { action: "calendar_item.reopen", entityId: item.id, actor },
          }),
        ).toBe(1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("lists open items by due date and records the reminder mail", async () => {
    const items = await loadOpenCalendarItems(prisma);
    const completed = await ruleItem("founding.blue-return-application");
    expect(items.length).toBeGreaterThan(0);
    expect(items.map((item) => item.id)).not.toContain(completed.id);
    const dates = items.map((item) => item.dueDate);
    expect([...dates].sort()).toEqual(dates);

    const today: CalendarDate = "2026-11-05";
    const notified = items.slice(0, 2).map((item) => item.id);
    await markCalendarItemsNotified(prisma, notified, today, { actor });
    for (const id of notified) {
      const row = await prisma.calendarItem.findUniqueOrThrow({ where: { id } });
      expect(row.lastNotifiedOn && fromDbDate(row.lastNotifiedOn)).toBe(today);
    }
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "calendar_item.notify" },
      orderBy: { at: "desc" },
    });
    expect(audit).toMatchObject({ actor, entity: "calendar_item", entityId: null });
    expect(audit.after).toEqual({ ids: notified, today });

    // Nothing to record: no write, no audit entry.
    const before = await prisma.auditLog.count();
    await markCalendarItemsNotified(prisma, [], addDays(today, 1), { actor });
    expect(await prisma.auditLog.count()).toBe(before);
  });

  // 完了にする / 未完了に戻す (24 §2). The items stay as the earlier tests left them: the sync has
  // run, and founding.blue-return-application is completed.

  it("completes an item once: when, by whom and an audit entry; a second time writes nothing", async () => {
    const item = await ruleItem("founding.social-insurance-application");
    expect(item.completedAt).toBeNull();
    const logged = () =>
      prisma.auditLog.count({ where: { action: "calendar_item.complete", entityId: item.id } });
    const auditBefore = await logged();

    const completed = await completeCalendarItem(prisma, item.id, { actor: owner });
    expect(completed).toMatchObject({ id: item.id, completedBy: owner });
    const row = await prisma.calendarItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(row.completedBy).toBe(owner);
    expect(row.completedAt?.getTime()).toBe(completed.completedAt?.getTime());

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "calendar_item.complete", entityId: item.id },
      orderBy: { at: "desc" },
    });
    expect(audit).toMatchObject({ actor: owner, entity: "calendar_item" });
    expect(audit.before).toMatchObject({ completedAt: null, completedBy: null });
    expect(audit.after).toMatchObject({
      completedAt: row.completedAt?.toISOString(),
      completedBy: owner,
    });

    // Again (another tab): the first record stays and nothing is logged.
    await completeCalendarItem(prisma, item.id, { actor: "other@example.com" });
    expect(
      (await prisma.calendarItem.findUniqueOrThrow({ where: { id: item.id } })).completedBy,
    ).toBe(owner);
    expect(await logged()).toBe(auditBefore + 1);

    // No more reminders for it.
    expect((await loadOpenCalendarItems(prisma)).map((open) => open.id)).not.toContain(item.id);
  });

  it("keeps a completed item off the sync, and puts it back on its rule once reopened", async () => {
    const item = await ruleItem("founding.social-insurance-application");
    const ruleDate = fromDbDate(item.dueDate);
    // The rule's date moved after the completion (simulated): the sync leaves the item alone.
    await prisma.calendarItem.update({
      where: { id: item.id },
      data: { dueDate: toDbDate("2026-11-20") },
    });
    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: 0,
      updated: 0,
      removed: 0,
    });
    expect(fromDbDate((await ruleItem(item.ruleKey ?? "")).dueDate)).toBe("2026-11-20");

    const reopened = await reopenCalendarItem(prisma, item.id, { actor: owner });
    expect(reopened).toMatchObject({ completedAt: null, completedBy: null });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "calendar_item.reopen", entityId: item.id },
      orderBy: { at: "desc" },
    });
    expect(audit).toMatchObject({ actor: owner, entity: "calendar_item" });
    expect(audit.before).toMatchObject({ completedBy: owner });
    expect(audit.after).toMatchObject({ completedAt: null, completedBy: null });

    // Open again: the next sync follows the rule.
    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: 0,
      updated: 1,
      removed: 0,
    });
    expect(fromDbDate((await ruleItem(item.ruleKey ?? "")).dueDate)).toBe(ruleDate);

    // Reopening an open item writes nothing.
    const reopenedCount = await prisma.auditLog.count({
      where: { action: "calendar_item.reopen", entityId: item.id },
    });
    await reopenCalendarItem(prisma, item.id, { actor: owner });
    expect(
      await prisma.auditLog.count({ where: { action: "calendar_item.reopen", entityId: item.id } }),
    ).toBe(reopenedCount);
  });

  it("rejects an item that does not exist", async () => {
    await expect(completeCalendarItem(prisma, "no-such-item", { actor: owner })).rejects.toThrow(
      SettingsError,
    );
    await expect(reopenCalendarItem(prisma, "no-such-item", { actor: owner })).rejects.toThrow(
      "この期限は見つかりません",
    );
  });

  it("lists the calendar by fiscal year: open items by due date, completed ones apart", async () => {
    const groups = await listCalendarItems(prisma, { payrollDetail: true });
    const years = await prisma.fiscalYear.findMany({ orderBy: { no: "asc" } });
    const yearGroups = groups.filter((group) => group.fiscalYear !== null);
    expect(yearGroups.map((group) => group.fiscalYear?.id)).toEqual(years.map((year) => year.id));
    // Items outside every year (none from the rules) come last, in one group.
    expect(groups.slice(0, yearGroups.length)).toEqual(yearGroups);
    expect(groups.length - yearGroups.length).toBeLessThanOrEqual(1);

    const rows = new Map((await prisma.calendarItem.findMany()).map((row) => [row.id, row]));
    const listed = groups.flatMap((group) => [...group.open, ...group.completed]);
    expect(new Set(listed.map((item) => item.id))).toEqual(new Set(rows.keys()));
    expect(listed).toHaveLength(rows.size);
    for (const group of groups) {
      expect(group.open.every((item) => item.completedAt === null)).toBe(true);
      expect(group.completed.every((item) => item.completedAt !== null)).toBe(true);
      for (const items of [group.open, group.completed]) {
        const dates = items.map((item) => item.dueDate);
        expect([...dates].sort()).toEqual(dates);
      }
      // A rule's item is in its own year; one of no year (a payroll payment) in its due date's.
      for (const item of [...group.open, ...group.completed]) {
        const fiscalYearId = rows.get(item.id)?.fiscalYearId ?? null;
        const year = group.fiscalYear;
        if (fiscalYearId !== null) expect(year?.id).toBe(fiscalYearId);
        else if (year)
          expect(year.startDate <= item.dueDate && item.dueDate <= year.endDate).toBe(true);
      }
    }
    const completed = await ruleItem("founding.blue-return-application");
    expect(groups[0]?.fiscalYear?.no).toBe(1);
    expect(groups[0]?.completed.map((item) => item.id)).toContain(completed.id);
  });

  it("lists a payroll payment by its due date and leaves its completion to the payroll screen", async () => {
    const payment = (id: string, ruleKey: string, dueDate: CalendarDate) =>
      prisma.calendarItem.create({
        data: {
          id,
          fiscalYearId: null,
          kind: "payment",
          title: `源泉所得税の納付（${ruleKey}）`,
          dueDate: toDbDate(dueDate),
          ruleKey,
        },
      });
    // As a pay run makes them (22 §7.1): in 第 1 期 by its date, and after every fiscal year.
    const inYear = await payment(
      "calendar-test-payroll-1",
      "payroll.withholding.2027-01",
      "2027-02-10",
    );
    const later = await payment(
      "calendar-test-payroll-2",
      "payroll.withholding.2099-01",
      "2099-02-10",
    );

    const groups = await listCalendarItems(prisma, { payrollDetail: true });
    const first = groups.find((group) => group.fiscalYear?.no === 1);
    expect(first?.open.find((item) => item.id === inYear.id)).toMatchObject({
      managedBy: "payroll",
      dueDate: "2027-02-10",
    });
    const taxReturn = await ruleItem("annual.tax-return");
    expect(first?.open.find((item) => item.id === taxReturn.id)?.managedBy).toBe("calendar");
    const last = groups.at(-1);
    expect(last?.fiscalYear).toBeNull();
    expect(last?.open.map((item) => item.id)).toContain(later.id);

    // 納付を登録 posts the entry and completes it on the payroll screen: not here, either way.
    const logged = () => prisma.auditLog.count({ where: { entityId: inYear.id } });
    const auditBefore = await logged();
    await expect(completeCalendarItem(prisma, inYear.id, { actor: owner })).rejects.toThrow(
      "給与の画面で納付を記録します",
    );
    await prisma.calendarItem.update({
      where: { id: inYear.id },
      data: { completedAt: new Date(), completedBy: owner },
    });
    await expect(reopenCalendarItem(prisma, inYear.id, { actor: owner })).rejects.toThrow(
      SettingsError,
    );
    const row = await prisma.calendarItem.findUniqueOrThrow({ where: { id: inYear.id } });
    expect(row.completedBy).toBe(owner);
    expect(await logged()).toBe(auditBefore);
  });

  it("takes a completed deadline off 要対応 and restores it on reopen", async () => {
    const item = await ruleItem("annual.tax-return");
    const today: CalendarDate = "2027-05-28";
    const key = `deadline:${item.id}`;
    expect(
      (await loadActionCenter(prisma, today)).items.find((row) => row.key === key),
    ).toMatchObject({ href: "/closing?tab=year-end&year=1#filing-procedure", label: "申告を開く" });

    await expect(completeCalendarItem(prisma, item.id, { actor: owner })).rejects.toThrow(
      "申告手順",
    );
    await markFilingDeadline(prisma, item.id, true, { actor: owner });
    expect((await loadActionCenter(prisma, today)).items.map((row) => row.key)).not.toContain(key);
    await markFilingDeadline(prisma, item.id, false, { actor: owner });
    expect((await loadActionCenter(prisma, today)).items.map((row) => row.key)).toContain(key);
  });

  it("names the calendar's audit rows and narrows the log to them", async () => {
    const item = await ruleItem("founding.social-insurance-application");
    const page = await listAuditLog(prisma, { entity: "calendar_item" });
    expect(page.rows.length).toBeGreaterThan(0);
    expect(page.rows.every((row) => row.entity === "calendar_item")).toBe(true);
    const reopen = page.rows.find(
      (row) => row.action === "calendar_item.reopen" && row.entityId === item.id,
    );
    expect(reopen?.target).toBe(`期限 ${item.title}`);
  });

  it("給与がオフの間は、算定基礎届の期限を一覧・通知・要対応に出さない", async () => {
    const prisma = testPrisma();
    const rollback = new Error("rollback test data");
    await expect(
      prisma.$transaction(async (tx) => {
        const item = await tx.calendarItem.create({
          data: {
            id: newId(),
            kind: "filing",
            title: "算定基礎届（架空）",
            ruleKey: ASSESSMENT_KEY,
            dueDate: toDbDate("2020-07-10"),
          },
        });
        const shown = async () => [
          (await listCalendarItems(tx)).some((group) =>
            group.open.some((row) => row.id === item.id),
          ),
          (await loadOpenCalendarItems(tx)).some((row) => row.id === item.id),
        ];
        expect(await shown()).toEqual([true, true]);
        await tx.company.updateMany({ data: { payrollEnabled: false } });
        expect(await shown()).toEqual([false, false]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("deletes an open item whose rule is gone, keeping its row in the audit log and completed ones", async () => {
    const fiscalYear = await prisma.fiscalYear.findFirstOrThrow({ where: { no: 1 } });
    const leftover = (id: string, ruleKey: string, completed: boolean) =>
      prisma.calendarItem.create({
        data: {
          id,
          fiscalYearId: fiscalYear.id,
          kind: "payment",
          title: "源泉所得税（納期の特例・7〜12 月分）（税務署）",
          dueDate: toDbDate("2027-01-20"),
          ruleKey,
          ...(completed ? { completedAt: new Date(), completedBy: owner } : {}),
        },
      });
    // As the 1/20 rule left them before the payroll took the withholding tax over (22 §7.1).
    const open = await leftover("calendar-test-gone-open", "annual.withholding-special-jan", false);
    const done = await leftover("calendar-test-gone-done", "annual.gone-for-test", true);
    const ofNoYear = await prisma.calendarItem.count({ where: { fiscalYearId: null } });

    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: 0,
      updated: 0,
      removed: 1,
    });
    expect(await prisma.calendarItem.findUnique({ where: { id: open.id } })).toBeNull();
    expect(await prisma.calendarItem.findUnique({ where: { id: done.id } })).not.toBeNull();
    // The payroll's items (no fiscal year, an earlier test) are not the rules' to delete.
    expect(await prisma.calendarItem.count({ where: { fiscalYearId: null } })).toBe(ofNoYear);

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: "calendar_item.delete", entityId: open.id },
    });
    expect(audit).toMatchObject({ actor, entity: "calendar_item", after: null });
    expect(audit.before).toMatchObject({
      ruleKey: "annual.withholding-special-jan",
      title: open.title,
      completedAt: null,
    });
    expect(await syncCalendarItems(prisma, { actor })).toEqual({
      created: 0,
      updated: 0,
      removed: 0,
    });
  });
});
