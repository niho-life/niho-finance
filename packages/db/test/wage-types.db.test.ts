import { payRevisionCandidate } from "@niho-finance/payroll";
import { Prisma } from "../src/prisma";
import { assert, describe, expect, it } from "vitest";
import {
  createEmployee,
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
  getPayrollRun,
  type Tx,
} from "../src";
import { filingRemuneration } from "../src/payroll-filings";
import { hasTestDatabase } from "./support/database";
import { testPrisma } from "./support/prisma";
import { createFiscalYear } from "./support/refs";

const actor = "wage-fixture@example.com";
const month = "2026-12";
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
        await tx.employee.updateMany({ data: { isActive: false } });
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
      await updateEmployee(tx, { ...hourly, id: h.id, unitPay: 1400n }, { actor });
      expect(await loadPayslip(tx, run.id, h.id)).toEqual(slip);
      expect((await getPayrollRun(tx, run.id))?.items).toEqual(run.items);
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
      expect(basis.every((row) => row.input.baseDays === null)).toBe(true);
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
      const changed = await filingRemuneration(tx, rows);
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
