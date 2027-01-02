// Requires features: payroll journal-export
import { expect, it, vi } from "vitest";
import { payroll } from "../src/features/payroll";
import { journalExport } from "../src/features/journal-export";
import { hasTestDatabase } from "./support/database";
import {
  day,
  owner,
  registerCompany,
  setupAccounting,
  withFeatureDatabase,
} from "./support/feature-database";

import { addDays } from "@niho-finance/ledger";
import {
  completeCalendarItem,
  confirmPayrollRun,
  createEmployee,
  createUser,
  finishYearEndReview,
  getCompanyFeatures,
  getOwnYearEndSubmission,
  loadActionCenter,
  loadPayrollDraft,
  loadPayslip,
  previewAttendance,
  previewPayrollRun,
  previewYearEnd,
  requestYearEndSubmissions,
  saveAttendance,
  saveOwnYearEndSubmission,
  savePayrollSettings,
  syncCalendarItems,
  todayInJapan,
} from "../src";
import { email } from "./support/feature-database";
import { transfer } from "./support/feature-transfer";
import { exportPending } from "./support/feature-exports";

vi.mock("../src/features", () => ({
  get features() {
    return [payroll, journalExport];
  },
}));

it.skipIf(!hasTestDatabase)("給与だけで勤怠集計の取込から明細・振込・年末調整・仕訳まで進む", () =>
  withFeatureDatabase("payroll_only", async (db) => {
    await registerCompany(db);
    const wallet = await setupAccounting(db);
    expect(await getCompanyFeatures(db)).toMatchObject({
      payroll: true,
      attendance: false,
      paidLeave: false,
      payables: false,
      expenseRequests: false,
      customers: false,
      dealProfit: false,
      hours: false,
      invoicing: false,
    });
    await savePayrollSettings(
      db,
      {
        kenpoPrefecture: "14",
        employmentInsuranceBusiness: "general",
        proration: "calendar",
        weekdays: [1, 2, 3, 4, 5],
      },
      owner,
    );
    const { employee } = await createEmployee(
      db,
      {
        kind: "employee",
        name: "架空 花子",
        birthDate: "1989-06-01",
        hiredOn: "2026-01-01",
        basePay: "240000",
        commuteAllowance: "2000",
        socialInsured: false,
        employmentInsured: false,
        taxColumn: "kou",
        dependents: "0",
        residentTax: "0",
      },
      owner,
    );
    await createUser(db, { email, role: "employee", employeeId: employee.id }, owner);
    const month = "2026-12";
    const byNumber = Buffer.from("従業員番号,出勤日数,法定外残業\r\nA7,20,1:00\r\n");
    const numbered = await previewAttendance(db, month, byNumber, {
      choices: { 0: employee.id },
      scheduledDays: 20,
      averageWorkMinutes: 9600,
    });
    expect(numbered.rows).toMatchObject([
      { employeeId: employee.id, attendance: { overtimeMinutes: 60 } },
    ]);
    const csv = Buffer.from(
      "従業員,開始日,終了日,状態,出勤日数,欠勤日数,有休日数,有休（分）,労働（分）,法定内（分）,時間外（分）,法定休日（分）,深夜（分）,遅刻早退（分）\r\n架空 花子,2026-12-01,2026-12-31,締め済み,20,0,0,0,9660,0,60,0,0,0\r\n",
    );
    const options = { choices: {}, scheduledDays: 20, averageWorkMinutes: 9600 };
    const preview = await previewAttendance(db, month, csv, options);
    expect(preview.step).toBe("review");
    expect(preview.rows).toMatchObject([
      {
        employeeId: employee.id,
        errors: [],
        attendance: { attendedDays: 20, overtimeMinutes: 60, workedMinutes: 9660 },
      },
    ]);
    await saveAttendance(db, month, csv, { ...options, confirmed: preview.version }, owner);
    const draft = await loadPayrollDraft(db, month);
    const input = { ...draft.input, paymentDate: day, payFromWalletId: wallet.id };
    const calculation = await previewPayrollRun(db, input);
    expect(calculation.items).toHaveLength(1);
    const run = await confirmPayrollRun(db, input, owner);
    const slip = await loadPayslip(db, run.id, employee.id);
    expect(slip?.pay.grossPay).toBeGreaterThan(242000n);
    await transfer(db, employee.id, wallet.id, run.id);
    await requestYearEndSubmissions(
      db,
      { year: 2026, employeeId: employee.id, due: addDays(todayInJapan(), 5) },
      owner,
    );
    const own = await getOwnYearEndSubmission(db, employee.id, email);
    expect(
      await saveOwnYearEndSubmission(
        db,
        employee.id,
        {
          id: own!.id,
          revision: 0,
          step: 6,
          declaration: own!.declaration,
          submit: true,
        },
        { actor: email },
      ),
    ).toMatchObject({ status: "submitted" });
    await finishYearEndReview(db, { id: own!.id, revision: 1, outcome: "accept" }, owner);
    const yearEnd = await previewYearEnd(db, 2026, employee.id);
    expect(yearEnd.totals.pay).toBeGreaterThan(0n);
    expect(yearEnd.result).toMatchObject({
      year: 2026,
      totalPay: yearEnd.totals.pay,
      eligible: true,
    });
    await exportPending(db, "給与");
    await syncCalendarItems(db, owner);
    const actions = () => loadActionCenter(db, day, { commentRole: "owner", payrollDetail: true });
    const notice = (await actions()).items.find((item) =>
      item.title.includes("給与支払事務所等の開設届"),
    );
    expect(notice?.label).toBe("完了にする");
    expect(notice?.calendarId).toBeTruthy();
    await completeCalendarItem(db, notice!.calendarId!, owner);
    expect((await actions()).items.some((item) => item.key === notice!.key)).toBe(false);
  }),
);
