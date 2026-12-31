import { payRevisionCandidate } from "@niho-finance/payroll";
import { Prisma } from "../src/prisma";
import { assert, describe, expect, it } from "vitest";
import {
  createEmployee,
  closeAttendance,
  previewAttendanceClosing,
  reopenAttendance,
  saveWorkSettings,
  getWorkSettings,
  enterWorkday,
  saveEmployeeAbsence,
  updateEmployee,
  loadPayrollDraft,
  listEmployees,
  savePayrollSettings,
  savePayrollAllowance,
  previewAttendance,
  saveAttendance,
  confirmPayrollRun,
  previewPayrollRun,
  loadPayslip,
  loadWithholdingLedger,
  workerWageLedger,
  saveAssessmentDays,
  saveRevisionNotice,
  loadPayrollFilings,
  getPayrollRun,
  type Tx,
} from "../src";
import type { CalendarDate } from "@niho-finance/ledger";
import { toDbDate } from "../src/dates";
import { newId } from "../src/ids";
import { filingRemuneration } from "../src/payroll-filings";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "wage-fixture@example.com";
const month = "2026-12" as const;
const rollback = new Error("rollback");
const common = {
  kind: "employee",
  birthDate: "1990-03-01",
  basePay: 250000n,
  commuteAllowance: 0n,
  socialInsured: false,
  employmentInsured: false,
  taxColumn: "kou",
  dependents: 0,
  residentTax: 0n,
};
const hourly = {
  ...common,
  name: "架空 時給",
  payType: "hourly" as const,
  unitPay: 1200n,
  dailyWorkMinutes: 480,
  hiredOn: "2026-12-16",
  commuteDaily: true,
  commuteAllowance: 500n,
};
const daily = {
  ...common,
  name: "架空 日給",
  payType: "daily" as const,
  unitPay: 9600n,
  dailyWorkMinutes: 480,
  leftOn: "2026-12-15",
};
async function isolated(fn: (tx: Tx) => Promise<void>) {
  await expect(
    testPrisma().$transaction(
      async (tx) => {
        // Other files share this book: their people are neither paid nor in the filings here.
        await tx.employee.updateMany({
          data: {
            isActive: false,
            socialInsured: false,
            insuredFrom: null,
            healthSmr: null,
            pensionSmr: null,
          },
        });
        await tx.allowance.updateMany({ data: { isActive: false } });
        await savePayrollSettings(
          tx,
          {
            kenpoPrefecture: "14",
            employmentInsuranceBusiness: "general",
            averageWorkMinutes: 9600,
            proration: "calendar",
            weekdays: [1, 2, 3, 4, 5],
          },
          { actor },
        );
        // Other files share this book: one may have paid the half-year taxes or closed a month.
        await tx.fiscalYear.updateMany({ data: { lockedThrough: null } });
        await tx.calendarItem.updateMany({
          where: { ruleKey: { startsWith: "payroll." } },
          data: { completedAt: null, completedBy: null },
        });
        await tx.payrollSettings.update({
          where: { id: 1 },
          data: { attendanceMapping: Prisma.DbNull },
        });
        await fn(tx);
        throw rollback;
      },
      { timeout: 30000 },
    ),
  ).rejects.toBe(rollback);
}

describe.skipIf(!hasTestDatabase)("日給・時給の支給", () => {
  it("退職月の確定支給がなければ保険料を控除し、固定手当を支給しない", () =>
    isolated(async (tx) => {
      const person = (
        await createEmployee(
          tx,
          {
            ...common,
            name: "架空 最終",
            leftOn: "2026-11-30",
            socialInsured: true,
            insuredFrom: "2026-04-01",
            healthSmr: 260000n,
            pensionSmr: 260000n,
            employmentInsured: true,
            residentTax: 10000n,
          },
          { actor },
        )
      ).employee;
      await savePayrollAllowance(
        tx,
        {
          name: "架空固定",
          kind: "payment",
          fixed: true,
          attendanceTreatment: "fixed_overtime",
          taxable: true,
          socialInsurance: true,
          employmentInsurance: true,
          isActive: true,
          employeeAllowances: [{ employeeId: person.id, amount: 20000n }],
        },
        { actor },
      );
      const bytes = new TextEncoder().encode("氏名,出勤日数,法定外残業\n架空 最終,20,2:00");
      const options = { choices: { "0": person.id }, scheduledDays: 20 };
      const preview = await previewAttendance(tx, month, bytes, options);
      await saveAttendance(tx, month, bytes, { ...options, confirmed: preview.version }, { actor });
      const { input } = await loadPayrollDraft(tx, month);
      const item = input.items.find((i) => i.employeeId === person.id)!;
      expect(item).toMatchObject({ taxablePay: null, residentTax: 0n });
      item.taxablePay = 250000n;
      item.residentTax = 1000n;
      const result = await previewPayrollRun(tx, {
        ...input,
        withholdingSpecialDue: false,
        residentTaxSpecialDue: false,
      });
      assert(result.kind === "complete");
      const paid = result.items.find((i) => i.employeeId === person.id)!;
      expect(paid.input.coverage).toMatchObject({ health: true, pension: true, employment: true });
      expect(paid.result.socialInsuranceEmployeeTotal).toBeGreaterThan(0n);
      expect(paid.input.residentTax).toBe(1000n);
      expect(paid.input.breakdown?.basePay).toBe(250000n);
      expect(paid.input.breakdown?.allowances).toContainEqual(
        expect.objectContaining({ name: "架空固定", amount: 0n }),
      );
      expect(paid.input.breakdown?.allowances).toContainEqual(
        expect.objectContaining({ id: "attendance-overtime", amount: 3906n }),
      );
      expect(result.officerWarnings).toContain("架空 最終 · 登録した手当は含めていません");
    }));

  it("締めから月給・時給・日給を計算し、確定した支給の締めを保護する", () =>
    isolated(async (tx) => {
      const owner = await tx.user.findUniqueOrThrow({ where: { email: "owner@example.com" } });
      const payMonth = "2026-11";
      const month = "2026-10";
      if (
        !(await tx.fiscalYear.count({
          where: {
            startDate: { lte: new Date("2026-11-01") },
            endDate: { gte: new Date("2026-11-01") },
          },
        }))
      )
        await createFiscalYear(tx, { no: 502, startDate: "2026-04-01", endDate: "2026-11-01" });
      await saveWorkSettings(
        tx,
        {
          ...(await getWorkSettings(tx, owner)),
          wageClosingDay: 31,
          publicHolidaysOff: false,
          attendancePayMonthOffset: 1,
          legalHoliday: 0,
          weekStart: 0,
          workStartMinutes: 540,
          workEndMinutes: 1080,
          breakMinutes: 60,
        },
        owner,
      );
      await tx.companyHoliday.updateMany({ data: { isActive: false } });
      const hiredOn = "2026-10-29";
      const m = (
        await createEmployee(
          tx,
          { ...common, basePay: 264000n, name: "架空 月給", hiredOn },
          { actor },
        )
      ).employee;
      const h = (await createEmployee(tx, { ...hourly, hiredOn }, { actor })).employee;
      const d = (await createEmployee(tx, { ...daily, hiredOn }, { actor })).employee;
      const employees = [m, h, d];
      const work = async (
        employeeId: string,
        workDate: "2026-10-29" | "2026-10-30" | "2026-10-31",
        hours: number,
      ) => {
        const timestamp = (hour: number) =>
          `${workDate}T${String(hour).padStart(2, "0")}:00:00+09:00`;
        await enterWorkday(tx, {
          employeeId,
          workDate,
          actor: owner,
          expectedRevision: 0,
          reason: "勤務の確認",
          after: {
            start: timestamp(9),
            end: timestamp(10 + hours),
            breaks: [{ start: timestamp(12), end: timestamp(13) }],
          },
        });
      };
      for (const employee of employees) await work(employee.id, "2026-10-29", 8);
      await saveEmployeeAbsence(
        tx,
        m.id,
        null,
        { kind: "childcare", startsOn: "2026-10-30", plannedThrough: "2026-10-30" },
        actor,
      );
      await work(h.id, "2026-10-30", 9);
      await work(h.id, "2026-10-31", 4);
      await enterWorkday(tx, {
        employeeId: d.id,
        workDate: "2026-10-30",
        actor: owner,
        expectedRevision: 0,
        reason: "有給休暇",
        after: { start: null, end: null, breaks: [], leave: "paid_leave" },
      });
      const preview = await previewAttendanceClosing(tx, { month, actor: owner });
      const selected = preview.employees.filter((row) => employees.some((e) => e.id === row.id));
      expect(selected).toHaveLength(3);
      expect(selected.map((row) => row.reasons)).toEqual([[], [], []]);
      await closeAttendance(tx, { month, employees: selected }, owner);
      const summaries = await tx.attendanceSummary.findMany({
        where: { payMonth, employeeId: { in: employees.map((e) => e.id) } },
      });
      expect(summaries.find((row) => row.employeeId === m.id)).toMatchObject({
        source: "closing",
        scheduledDays: new Prisma.Decimal(22),
        absentDays: new Prisma.Decimal(1),
      });
      expect(summaries.find((row) => row.employeeId === h.id)).toMatchObject({
        workedDays: 3,
        workedMinutes: 1260,
        withinMinutes: 240,
        overtimeMinutes: 60,
      });
      const input = {
        ...(await loadPayrollDraft(tx, payMonth)).input,
        paymentDate: "2026-11-01" as const,
        payFromWalletId: null,
        withholdingSpecialDue: false,
        residentTaxSpecialDue: false,
      };
      const shown = await previewPayrollRun(tx, input);
      assert(shown.kind === "complete");
      const breakdown = (id: string) =>
        shown.items.find((row) => row.employeeId === id)!.input.breakdown!;
      expect(breakdown(m.id).taxablePay).toBe(252000n);
      expect(breakdown(h.id)).toMatchObject({
        basePay: 24000n,
        commutePay: 1500n,
        taxablePay: 25500n,
      });
      expect(breakdown(d.id)).toMatchObject({ basePay: 9600n, taxablePay: 19200n });
      await confirmPayrollRun(
        tx,
        { ...input, expected: shown.expected, tableIds: shown.tableIds },
        { actor },
      );
      await expect(
        reopenAttendance(tx, { month, employeeIds: [m.id], reason: "再確認" }, owner),
      ).rejects.toThrow("支給が確定");
      const late = (
        await createEmployee(tx, { ...common, name: "架空 後日", hiredOn: "2026-10-30" }, { actor })
      ).employee;
      await work(late.id, "2026-10-30", 8);
      await saveWorkSettings(
        tx,
        { ...(await getWorkSettings(tx, owner)), attendancePayMonthOffset: null },
        owner,
      );
      const after = await previewAttendanceClosing(tx, { month, actor: owner });
      expect(after).toMatchObject({ automatic: true, offset: 1, payMonth });
      const row = after.employees.find((e) => e.id === late.id)!;
      expect(row.applied).toBe(false);
      await closeAttendance(tx, { month, employees: [row] }, owner);
      expect(await tx.attendanceSummary.count({ where: { employeeId: late.id } })).toBe(0);
      await reopenAttendance(tx, { month, employeeIds: [late.id], reason: "再確認" }, owner);
    }));
  it("勤怠から確定し、入退社月と単価変更後の明細を検証する", () =>
    isolated(async (tx) => {
      const h = (await createEmployee(tx, hourly, { actor })).employee;
      const d = (await createEmployee(tx, daily, { actor })).employee;
      expect((await listEmployees(tx)).find((row) => row.id === h.id)).toMatchObject({
        unitPay: 1200n,
        basePay: 250000n,
      });
      const m = (await createEmployee(tx, { ...common, name: "架空 月給" }, { actor })).employee;
      await savePayrollAllowance(
        tx,
        {
          name: "架空控除",
          kind: "deduction",
          fixed: false,
          taxable: false,
          socialInsurance: false,
          employmentInsurance: false,
          isActive: true,
          employeeAllowances: [],
        },
        { actor },
      );
      const draft = {
        ...(await loadPayrollDraft(tx, month)).input,
        withholdingSpecialDue: false,
        residentTaxSpecialDue: false,
      };
      expect(draft.items.find((row) => row.employeeId === h.id)?.taxablePay).toBeNull();
      await expect(confirmPayrollRun(tx, draft, { actor })).rejects.toThrow(
        "勤怠を取り込むか、基本給を入力してください",
      );
      const manual = {
        ...draft,
        items: draft.items.map((row) =>
          row.employeeId === m.id
            ? row
            : { ...row, taxablePay: 0n, commuteAllowance: row.commuteAllowance ?? 3000n },
        ),
      };
      expect(
        (await previewPayrollRun(tx, manual)).items.find((row) => row.employeeId === h.id)?.input
          .breakdown?.basePay,
      ).toBe(0n);
      const missingCommute = await previewPayrollRun(tx, {
        ...manual,
        items: manual.items.map((row) =>
          row.employeeId === h.id ? { ...row, commuteAllowance: null } : row,
        ),
      });
      assert(missingCommute.kind === "partial");
      expect(missingCommute.issues[0]?.message).toContain("当月の通勤手当を入力してください");
      const csvRows = [
        "氏名,出勤日数,総労働時間,有休日数,法定外残業,法定内残業,遅刻早退",
        "架空 時給,9.5,82:00,1,2:00,1:00,0:30",
        "架空 日給,8.5,,1,1:00,0:30,0:15",
        "架空 月給,20,160:00,0,0:00,0:00,0:00",
      ];
      const csv = new TextEncoder().encode(csvRows.join("\n"));
      const options = { choices: {}, scheduledDays: 20 };
      const twoPeople = new TextEncoder().encode(
        csvRows.filter((line) => !line.startsWith(h.name)).join("\n"),
      );
      const attendance = await previewAttendance(tx, month, twoPeople, options);
      await saveAttendance(
        tx,
        month,
        twoPeople,
        { ...options, confirmed: attendance.version },
        { actor },
      );
      const before = await tx.journalEntry.count();
      const partial = await previewPayrollRun(tx, draft);
      await expect(confirmPayrollRun(tx, draft, { actor })).rejects.toThrow(
        "勤怠を取り込むか、基本給を入力してください",
      );
      expect(await tx.journalEntry.count()).toBe(before);
      expect(await tx.payrollRun.count({ where: { payMonth: month } })).toBe(0);
      assert(partial.kind === "partial");
      expect(partial.items).toHaveLength(2);
      expect(partial.issues).toEqual([
        {
          employeeId: h.id,
          name: h.name,
          field: `items.${draft.items.findIndex((item) => item.employeeId === h.id)}.taxablePay`,
          message: "勤怠を取り込むか、基本給を入力してください",
        },
      ]);
      for (const key of [
        "totals",
        "entries",
        "schedule",
        "previous",
        "digest",
        "expected",
        "tableIds",
      ]) {
        expect(partial).not.toHaveProperty(key);
      }
      await expect(
        previewPayrollRun(tx, { ...draft, payFromWalletId: "missing-wallet" }),
      ).rejects.toMatchObject({ field: "payFromWalletId" });
      const preview = await previewAttendance(tx, month, csv, options);
      expect(preview.rows.map((row) => row.errors)).toEqual([[], [], []]);
      await saveAttendance(tx, month, csv, { ...options, confirmed: preview.version }, { actor });
      const manualPreview = await previewPayrollRun(tx, manual);
      assert(manualPreview.kind === "partial");
      expect(manualPreview.issues[0]?.message).toContain("基本給は勤怠から計算しています");
      const complete = await previewPayrollRun(tx, draft);
      assert(complete.kind === "complete");
      const index = draft.items.findIndex((item) => item.employeeId === m.id);
      const monthly = draft.items[index]!;
      for (const change of [
        { taxablePay: "" },
        { taxablePay: "不正" },
        { allowances: [{ id: monthly.allowances![0]!.id, amount: "900000" }] },
      ]) {
        const input = {
          ...draft,
          items: draft.items.map((row, i) => (i === index ? { ...row, ...change } : row)),
        };
        const result = await previewPayrollRun(tx, input);
        assert(result.kind === "partial");
        expect(result.items).toEqual(complete.items.filter((item) => item.employeeId !== m.id));
        expect(result.issues[0]).toMatchObject({
          employeeId: m.id,
          field: "allowances" in change ? `items.${index}` : `items.${index}.taxablePay`,
        });
        await expect(confirmPayrollRun(tx, input, { actor })).rejects.toThrow();
      }
      expect(await tx.journalEntry.count()).toBe(before);
      expect(await tx.payrollRun.count({ where: { payMonth: month } })).toBe(0);
      const restored = await previewPayrollRun(tx, draft);
      assert(restored.kind === "complete");
      expect(restored.digest).toBe(complete.digest);
      const run = await confirmPayrollRun(
        tx,
        { ...draft, expectedDigest: complete.digest },
        { actor },
      );
      expect(partial.items).toEqual(run.items.filter((item) => item.employeeId !== h.id));
      const breakdown = (id: string) =>
        run.items.find((row) => row.employeeId === id)!.input.breakdown!;
      // 1200 × 80、500 × 10、1200 × 8、有休と残業を別に支給。
      expect(breakdown(h.id)).toMatchObject({
        basePay: 96000n,
        commutePay: 5000n,
        fixedRemuneration: 202000n,
        taxablePay: 108600n,
        wage: { targetMinutes: 4800 },
      });
      expect(breakdown(h.id).allowances.find((item) => item.name === "有給休暇")?.amount).toBe(
        9600n,
      );
      // 9600 × 8.5 + 9600 + 600 + 1500 - 300
      expect(breakdown(d.id)).toMatchObject({
        basePay: 81600n,
        taxablePay: 93000n,
        wage: { targetDays: 8.5 },
      });
      expect(breakdown(m.id).basePay).toBe(250000n);
      const lines = await tx.journalLine.findMany({ where: { journalEntryId: run.payEntry!.id } });
      expect(lines.length).toBeGreaterThan(0);
      expect(
        lines.reduce((sum, row) => sum + (row.side === "debit" ? row.amount : -row.amount), 0n),
      ).toBe(0n);
      const slip = await loadPayslip(tx, run.id, h.id);
      await updateEmployee(
        tx,
        { ...hourly, id: h.id, commuteMethod: "vehicle" as const, commuteKm: 2 },
        { actor },
      );
      expect(await loadPayslip(tx, run.id, h.id)).toEqual(slip);
      await updateEmployee(tx, { ...hourly, id: h.id, unitPay: 1400n }, { actor });
      expect(await loadPayslip(tx, run.id, h.id)).toEqual(slip);
      expect((await getPayrollRun(tx, run.id))?.items).toEqual(run.items);
    }));
  it("通勤手当の課税分と算定の訂正を確定支給から読み出す", () =>
    isolated(async (tx) => {
      const staff = {
        ...hourly,
        name: "架空 通勤",
        hiredOn: "2026-04-01",
        socialInsured: true,
        insuredFrom: "2026-04-01",
        healthSmr: 260000n,
        pensionSmr: 260000n,
        employmentInsured: true,
        shortTime: "specified" as const,
        commuteMethod: "vehicle" as const,
        commuteKm: 2,
      };
      const { employee } = await createEmployee(tx, staff, { actor });
      const { input } = await loadPayrollDraft(tx, month);
      const run = await confirmPayrollRun(
        tx,
        {
          ...input,
          items: input.items.map((item) => ({
            ...item,
            taxablePay: 250000n,
            commuteAllowance: 10000n,
          })),
        },
        { actor },
      );
      expect(run.items[0]?.input.breakdown).toMatchObject({
        taxableCommute: 5800n,
        taxablePay: 255800n,
        nonTaxablePay: 4200n,
        employmentWages: 260000n,
        socialRemuneration: 260000n,
      });
      await updateEmployee(tx, { ...staff, id: employee.id, commuteKm: 95 }, { actor });
      expect((await loadPayslip(tx, run.id, employee.id))?.pay).toMatchObject({
        taxablePay: 255800n,
        commuteAllowance: 10000n,
        grossPay: 260000n,
      });
      expect((await loadWithholdingLedger(tx, 2026, employee.id))?.totals.taxablePay).toBe(255800n);
      expect((await workerWageLedger(tx, employee.id, 2026)).rows[0]).toMatchObject({
        taxableCommute: 5800n,
        taxablePay: 255800n,
        commute: 10000n,
      });
      const monthly = [{ payMonth: month, items: run.items }];
      expect((await filingRemuneration(tx, monthly))[0]?.input.baseDays).toBeNull();
      await saveAssessmentDays(
        tx,
        { employeeId: employee.id, payMonth: month, days: 11 },
        { actor },
      );
      expect((await filingRemuneration(tx, monthly))[0]?.input).toMatchObject({
        baseDays: 11,
        shortTime: "specified",
      });
      await saveAssessmentDays(
        tx,
        { employeeId: employee.id, payMonth: month, days: 15, reason: "勤怠確認" },
        { actor },
      );
      expect((await filingRemuneration(tx, monthly))[0]?.input.baseDays).toBe(15);
      expect(
        await tx.auditLog.count({
          where: { entityId: employee.id, action: "employee.assessment_days", reason: "勤怠確認" },
        }),
      ).toBe(1);
      await saveRevisionNotice(tx, { employeeId: employee.id, year: 2026, month: 8 }, { actor });
      expect((await loadPayrollFilings(tx, 2026)).excluded).toContainEqual(
        expect.objectContaining({ employeeId: employee.id, notice: 8 }),
      );
      await saveRevisionNotice(tx, { employeeId: employee.id, year: 2026, month: null }, { actor });
      expect(
        (await loadPayrollFilings(tx, 2026)).excluded.some((row) => row.employeeId === employee.id),
      ).toBe(false);
    }));
  it("導入前の月を算定基礎に含め、記録の無い月があれば平均を出さない", () =>
    isolated(async (tx) => {
      const { employee } = await createEmployee(
        tx,
        {
          ...hourly,
          name: "架空 算定",
          hiredOn: "2025-01-01",
          socialInsured: true,
          insuredFrom: "2025-01-01",
          healthSmr: 260000n,
          pensionSmr: 260000n,
          shortTime: "partTime" as const,
        },
        { actor, today: "2026-12-01" },
      );
      const mine = async () =>
        (await loadPayrollFilings(tx, 2031)).review.find((row) => row.employeeId === employee.id);
      const add = (month: string, taxablePay: bigint, basisDays: number | null) =>
        tx.priorPay.create({
          data: {
            id: newId(),
            employeeId: employee.id,
            kind: "monthly",
            paymentDate: toDbDate(`2031-${month}-25` as CalendarDate),
            taxablePay,
            nonTaxablePay: 0n,
            socialInsurance: 0n,
            employmentInsurance: 0n,
            withheld: 0n,
            residentTax: 0n,
            taxColumn: "kou",
            healthSmr: 260000n,
            pensionSmr: 260000n,
            basisDays,
          },
        });
      await add("05", 240000n, 16);
      await add("06", 100000n, null);
      expect(await mine()).toMatchObject({
        unrecorded: ["2031-04"],
        baseDaysMissing: true,
        average: null,
        health: null,
      });
      await add("04", 200000n, 15);
      await saveAssessmentDays(
        tx,
        { employeeId: employee.id, payMonth: "2031-06", days: 14 },
        { actor },
      );
      const settled = await loadPayrollFilings(tx, 2031);
      expect(settled.complete).toBe(true);
      expect(await mine()).toMatchObject({ unrecorded: [], average: 220000n, previous: false });
      await saveAssessmentDays(
        tx,
        ["2031-04", "2031-05"].map((payMonth) => ({
          employeeId: employee.id,
          payMonth,
          days: 10,
        })),
        { actor },
      );
      expect(await mine()).toMatchObject({ average: null, previous: true, health: 260000n });
      await expect(
        saveAssessmentDays(
          tx,
          { employeeId: employee.id, payMonth: "2031-07", days: 20 },
          { actor },
        ),
      ).rejects.toThrow("支給の記録がありません");
      // Nobody was paid in June: the list opens at the end of the month, or by the answer.
      await tx.priorPay.updateMany({
        where: { employeeId: employee.id, paymentDate: toDbDate("2031-06-25") },
        data: { deletedAt: new Date() },
      });
      const filings = (today: CalendarDate) => loadPayrollFilings(tx, 2031, today);
      expect(await filings("2031-06-30")).toMatchObject({ juneReady: false, complete: false });
      expect(await filings("2031-07-01")).toMatchObject({ juneReady: true, complete: false });
      await saveAssessmentDays(
        tx,
        { employeeId: employee.id, payMonth: "2031-06", days: 0, unpaid: true },
        { actor },
      );
      expect(await filings("2031-06-30")).toMatchObject({ juneReady: true, complete: true });
    }));
  it("無給の月は本人ごとに記録し、途中入社の月は日割りかを答えるまで確定しない", () =>
    isolated(async (tx) => {
      const { employee } = await createEmployee(
        tx,
        {
          ...common,
          name: "架空 途中",
          hiredOn: "2031-04-10",
          socialInsured: true,
          insuredFrom: "2031-04-10",
          healthSmr: 300000n,
          pensionSmr: 300000n,
        },
        { actor, today: "2031-07-01" },
      );
      const employeeId = employee.id;
      const mine = async () =>
        (await loadPayrollFilings(tx, 2031)).review.find((row) => row.employeeId === employeeId)!;
      const add = (month: string, taxablePay: bigint, period = true) =>
        tx.priorPay.create({
          data: {
            id: newId(),
            employeeId,
            kind: "monthly",
            paymentDate: toDbDate(`2031-${month}-25` as CalendarDate),
            taxablePay,
            nonTaxablePay: 0n,
            socialInsurance: 0n,
            employmentInsurance: 0n,
            withheld: 0n,
            residentTax: 0n,
            taxColumn: "kou",
            basisDays: 21,
            ...(period
              ? {
                  startsOn: toDbDate(`2031-${month}-01` as CalendarDate),
                  endsOn: toDbDate(`2031-${month}-30` as CalendarDate),
                }
              : {}),
          },
        });
      await add("05", 300000n);
      await add("06", 0n);
      // The month of joining is a gap as well, until it is said to be unpaid.
      expect(await mine()).toMatchObject({ unrecorded: ["2031-04"], average: null });
      const unpaid = { employeeId, payMonth: "2031-04", days: 0, unpaid: true };
      await saveAssessmentDays(tx, unpaid, { actor });
      expect(await mine()).toMatchObject({
        unrecorded: [],
        average: 300000n,
        // Nothing was paid in June: 0 days, whatever the record says.
        months: [{ baseDays: 0 }, { baseDays: 21 }, { baseDays: 0, total: 0n }],
      });
      // A record registered later takes the place of the answer.
      await add("04", 150000n);
      expect(await mine()).toMatchObject({
        average: null,
        baseDaysMissing: true,
        months: [{ prorated: null, joined: true, baseDays: 21 }, {}, {}],
      });
      await expect(saveAssessmentDays(tx, unpaid, { actor })).rejects.toThrow("支給の記録");
      const answer = (prorated: boolean) =>
        saveAssessmentDays(tx, { employeeId, payMonth: "2031-04", days: 21, prorated }, { actor });
      await answer(true);
      expect((await mine()).average).toBe(300000n);
      await answer(false);
      expect((await mine()).average).toBe(225000n);
      // Without the period: paid in April, so May was a whole month; not paid, May may be the first.
      await tx.priorPay.updateMany({
        where: { employeeId },
        data: { startsOn: null, endsOn: null },
      });
      expect((await mine()).months).toMatchObject([
        { joined: true },
        { joined: false, prorated: false },
        { joined: false },
      ]);
      await tx.priorPay.updateMany({
        where: { employeeId, paymentDate: toDbDate("2031-04-25") },
        data: { deletedAt: new Date() },
      });
      await saveAssessmentDays(tx, unpaid, { actor });
      expect(await mine()).toMatchObject({
        average: null,
        months: [{ total: 0n }, { joined: true, prorated: null }, { joined: false }],
      });
    }));
  it("導入前だけの 3 か月からも月額変更の候補を出し、反映済みの額なら出さない", () =>
    isolated(async (tx) => {
      const { employee } = await createEmployee(
        tx,
        {
          ...common,
          name: "架空 昇給",
          hiredOn: "2025-01-01",
          socialInsured: true,
          insuredFrom: "2025-01-01",
          healthSmr: 260000n,
          pensionSmr: 260000n,
        },
        { actor, today: "2026-07-01" },
      );
      for (const [month, pay] of [
        ["03", 260000n],
        ["04", 340000n],
        ["05", 340000n],
        ["06", 340000n],
      ] as const)
        await tx.priorPay.create({
          data: {
            id: newId(),
            employeeId: employee.id,
            kind: "monthly",
            paymentDate: toDbDate(`2026-${month}-25` as CalendarDate),
            taxablePay: pay,
            nonTaxablePay: 0n,
            socialInsurance: 0n,
            employmentInsurance: 0n,
            withheld: 0n,
            residentTax: 0n,
            taxColumn: "kou",
            healthSmr: 260000n,
            pensionSmr: 260000n,
            fixedPay: pay,
            basisDays: 30,
          },
        });
      const found = async () =>
        (await loadPayrollFilings(tx, 2026)).revisionRows.flatMap(({ payMonth, candidates }) =>
          candidates
            .filter((row) => row.employeeId === employee.id)
            .map(({ effective, name }) => ({ payMonth, effective, name })),
        );
      expect(await found()).toEqual([
        { payMonth: "2026-06", effective: "2026-07", name: "架空 昇給" },
      ]);
      await tx.employee.update({
        where: { id: employee.id },
        data: { healthSmr: 340000n, pensionSmr: 340000n },
      });
      expect(await found()).toEqual([]);
    }));
  it("役員と不正な単価・所定分は DB でも拒否する", async () => {
    const db = testPrisma();
    await expect(createEmployee(db, { ...hourly, kind: "officer" }, { actor })).rejects.toThrow(
      "役員は月給",
    );
    for (const patch of [
      { kind: "officer" as const },
      { unitPay: 0n },
      { dailyWorkMinutes: 1441 },
      { unitPay: null },
      { dailyWorkMinutes: null },
      { payType: "monthly" as const },
    ]) {
      await expect(
        db.$transaction(async (tx) => {
          const { employee } = await createEmployee(tx, hourly, { actor });
          await tx.employee.update({ where: { id: employee.id }, data: patch });
          throw rollback;
        }),
      ).rejects.toThrow(/employee_wage_type_check/);
    }
  });
  it("実績の変動だけでは候補を出さず、単価変更のときは日数要確認で候補を出す", () =>
    isolated(async (shared) => {
      // The payroll tests keep their year and their confirmed runs in this book, or have not run yet.
      const covered = await shared.fiscalYear.count({
        where: {
          startDate: { lte: new Date("2026-04-01") },
          endDate: { gte: new Date("2026-07-31") },
        },
      });
      if (!covered) {
        await createFiscalYear(shared, { no: 501, startDate: "2026-04-01", endDate: "2026-11-01" });
      }
      const noRuns = { findMany: () => Promise.resolve([]) };
      const tx = new Proxy(shared, {
        get: (target, key) =>
          key === "payrollRun" ? noRuns : (Reflect.get(target, key) as unknown),
      });
      const { employee } = await createEmployee(
        tx,
        {
          ...hourly,
          hiredOn: "2026-04-01",
          socialInsured: true,
          insuredFrom: "2026-04-01",
          healthSmr: 190000n,
          pensionSmr: 190000n,
        },
        { actor, today: "2026-12-01" },
      );
      const months = ["2026-04", "2026-05", "2026-06", "2026-07"] as const;
      const rows = [];
      for (const [index, payMonth] of months.entries()) {
        await tx.attendanceSummary.create({
          data: {
            employeeId: employee.id,
            payMonth,
            workedMinutes: index ? 9600 + index * 60 : 4800,
            attendedDays: 20,
            scheduledDays: 20,
            absentDays: 0,
            latenessMinutes: 0,
            overtimeMinutes: 0,
            over60Minutes: 0,
            holidayMinutes: 0,
            nightMinutes: 0,
            averageWorkMinutes: 9600,
          },
        });
        const { input } = await loadPayrollDraft(tx, payMonth);
        const preview = await previewPayrollRun(tx, input);
        rows.push({ payMonth, items: preview.items });
      }
      const basis = await filingRemuneration(tx, rows);
      expect(basis.map((row) => row.input.fixed)).toEqual([202000n, 202000n, 202000n, 202000n]);
      expect(basis.every((row) => row.input.baseDays === 20)).toBe(true);
      const withoutAttendance = rows.map(({ payMonth, items }) => ({
        payMonth,
        items: items.map((item) => ({
          ...item,
          input: { ...item.input, breakdown: { ...item.input.breakdown!, attendance: undefined } },
        })),
      }));
      const unknown = await filingRemuneration(tx, withoutAttendance);
      expect(unknown.every((row) => row.input.baseDays === null)).toBe(true);
      expect(
        payRevisionCandidate(
          "2026-07",
          basis.map((row) => row.input),
          "14",
        ),
      ).toBeNull();
      await tx.employee.update({ where: { id: employee.id }, data: { unitPay: 2400n } });
      for (const payMonth of months.slice(1)) {
        const preview = await previewPayrollRun(tx, (await loadPayrollDraft(tx, payMonth)).input);
        rows[months.indexOf(payMonth)] = { payMonth, items: preview.items };
      }
      const known = await filingRemuneration(tx, rows);
      expect(
        payRevisionCandidate(
          "2026-07",
          known.map((row) => row.input),
          "14",
        ),
      ).toMatchObject({ baseDaysMissing: false });
      const changed = await filingRemuneration(
        tx,
        rows.map(({ payMonth, items }) => ({
          payMonth,
          items: items.map((item) => ({
            ...item,
            input: {
              ...item.input,
              breakdown: { ...item.input.breakdown!, attendance: undefined },
            },
          })),
        })),
      );
      expect(
        payRevisionCandidate(
          "2026-07",
          changed.map((row) => row.input),
          "14",
        ),
      ).toMatchObject({ baseDaysMissing: true });
      const revised = await previewPayrollRun(tx, (await loadPayrollDraft(tx, "2026-07")).input);
      expect(revised.items[0]?.input.breakdown?.fixedRemuneration).toBe(394000n);
    }));
});
