import { renderToStaticMarkup } from "react-dom/server";
import { PDFDocument } from "pdf-lib";
import { it, expect } from "vitest";
import { payrollBreakdown } from "@niho-finance/payroll";
import type { Payslip } from "@niho-finance/db";
import { payslipData } from "@/app/(app)/payroll/_lib/payslip-lines";
import { PayslipSheet } from "@/app/(app)/payroll/_components/payslip-sheet";
import { AttendanceSummary } from "@/app/(app)/payroll/_components/attendance-summary";
import { renderPdf } from "@/lib/pdf/render";
import { PayslipDocument } from "@/lib/pdf/payslip";

const breakdown = payrollBreakdown(320000n, 0n, [], { mode: "none", days: 1, total: 1 });
const slip: Payslip = {
  runId: "run",
  companyName: "架空株式会社",
  payMonth: "2026-12",
  paymentDate: "2026-12-25",
  employee: { name: "架空 花子", id: "worker", kind: "employee" },
  pay: { taxablePay: 320000n, commuteAllowance: 0n, grossPay: 320000n },
  deductions: {
    health: 0n,
    pension: 0n,
    employmentInsurance: 0n,
    incomeTax: 0n,
    residentTax: 0n,
    adjustments: { incomeTax: 0n, socialInsurance: 0n },
    extraPremium: null,
    total: 0n,
  },
  netPay: 320000n,
  reference: {
    healthSmr: null,
    pensionSmr: null,
    taxColumn: { column: "kou", dependents: 0 },
    premiumMonth: "2026-11",
    coverage: { health: false, care: false, pension: false, employment: false },
    socialInsuranceExempt: false,
    adjustmentNote: null,
  },
};
it("勤怠がなくても確定時の有休残日数を画面と PDF に渡す", async () => {
  const data = payslipData({ ...slip, leaveRemaining: 0 });
  expect(data.attendance).toEqual([{ label: "有休残日数", value: "0 日" }]);
  expect(renderToStaticMarkup(<PayslipSheet data={data} />)).toContain("有休残日数");
  expect(renderToStaticMarkup(<AttendanceSummary lines={data.attendance} />)).toContain("0 日");
  const bytes = await renderPdf(<PayslipDocument payslip={data} />);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
});
it("勤怠のない明細では欄を省く", () => {
  const data = payslipData({ ...slip, breakdown });
  expect(renderToStaticMarkup(<PayslipSheet data={data} />)).not.toContain("勤怠");
  expect(renderToStaticMarkup(<AttendanceSummary lines={data.attendance} />)).toBe("");
});
it("経理と本人の明細で同じ勤怠を表示し、PDF は 1 ページに収める", async () => {
  const data = payslipData({
    ...slip,
    breakdown: {
      ...breakdown,
      attendance: {
        attendedDays: 19.5,
        scheduledDays: 20,
        absentDays: 0,
        paidLeaveDays: 0.5,
        paidLeaveMinutes: 30,
        workedMinutes: 9630,
        withinMinutes: 30,
        overtimeMinutes: 90,
        over60Minutes: 0,
        nightMinutes: 30,
        holidayMinutes: 60,
        averageWorkMinutes: 9600,
        latenessMinutes: 0,
      },
    },
  });
  for (const html of [
    renderToStaticMarkup(<PayslipSheet data={data} />),
    renderToStaticMarkup(<AttendanceSummary lines={data.attendance} />),
  ]) {
    for (const value of ["勤怠", "19.5 日", "0.5 日", "160:30", "2:00", "0:30", "1:00"])
      expect(html).toContain(value);
  }
  const bytes = await renderPdf(<PayslipDocument payslip={data} />);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
});

it.each([
  ["hourly", "時給", 1200n],
  ["daily", "日給", 9600n],
] as const)("確定時の単価と有休を明細に表示する %s", async (payType, label, unitPay) => {
  const data = payslipData({
    ...slip,
    breakdown: {
      ...breakdown,
      wage: {
        payType,
        unitPay,
        commuteDaily: true,
        dailyWorkMinutes: 480,
        targetDays: payType === "daily" ? 19.5 : null,
        targetMinutes: payType === "hourly" ? 9480 : null,
      },
      allowances: [
        {
          id: "attendance-leave",
          name: "有給休暇",
          kind: "payment",
          amount: 12600n,
          fixed: false,
          taxable: true,
          employmentInsurance: true,
          socialInsurance: true,
        },
      ],
      attendance: {
        attendedDays: 19.5,
        scheduledDays: 20,
        absentDays: 0,
        paidLeaveDays: 0.5,
        paidLeaveMinutes: 30,
        workedMinutes: 9630,
        withinMinutes: 30,
        overtimeMinutes: 90,
        over60Minutes: 0,
        nightMinutes: 30,
        holidayMinutes: 60,
        averageWorkMinutes: 9600,
        latenessMinutes: 0,
      },
    },
  });
  expect(data.attendance).toContainEqual({
    label,
    value: payType === "hourly" ? "1,200 円" : "9,600 円",
  });
  expect(data.pay).toContainEqual({ label: "有給休暇", amount: "12,600" });
  const bytes = await renderPdf(<PayslipDocument payslip={data} />);
  expect((await PDFDocument.load(bytes)).getPageCount()).toBe(1);
});

it("時間が残る人の控えを日と時間で表示する", () => {
  const data = payslipData({ ...slip, leaveRemaining: { days: 3, minutes: 240 } });
  expect(data.attendance).toEqual([{ label: "有休残日数", value: "3 日と 4 時間" }]);
});
