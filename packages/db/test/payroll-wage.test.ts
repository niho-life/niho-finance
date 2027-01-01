import { expect, it } from "vitest";
import { payForRow } from "../src/payroll-wage";
import type { EmployeeRecord } from "../src/payroll";
import { payrollRunItemSchema, payrollRunPreviewSchema, payrollRunSchema } from "../src/schemas";

const employee: EmployeeRecord = {
  id: "worker",
  name: "架空 花子",
  kind: "employee",
  birthDate: "1990-01-02",
  hiredOn: "2026-12-16",
  leftOn: null,
  payType: "hourly",
  unitPay: 1200n,
  dailyWorkMinutes: 480,
  shortTime: "regular",
  commuteMethod: "unset",
  commuteKm: 0,
  commuteFare: 0n,
  commuteToll: 0n,
  commuteParking: 0n,
  commuteDaily: true,
  basePay: 300000n,
  commuteAllowance: 500n,
  socialInsured: false,
  insuredFrom: null,
  healthSmr: null,
  pensionSmr: null,
  employmentInsured: false,
  taxColumn: "kou",
  dependents: 0,
  residentTax: 0n,
  isActive: true,
};
const input = {
  attendedDays: 9.5,
  scheduledDays: 10.5,
  absentDays: 0,
  paidLeaveDays: 1,
  paidLeaveMinutes: 150,
  workedMinutes: 9630,
  withinMinutes: 60,
  overtimeMinutes: 360,
  over60Minutes: 0,
  holidayMinutes: 120,
  nightMinutes: 0,
  latenessMinutes: 30,
  averageWorkMinutes: 9600,
};
const row = payrollRunItemSchema.parse({
  employeeId: "worker",
  taxablePay: null,
  commuteAllowance: 0n,
  residentTax: 0n,
  incomeTaxAdjustment: 0n,
  socialInsuranceAdjustment: 0n,
  adjustmentNote: null,
});
it("確認では金額の不備を個別に返し、確定では全体を拒む", () => {
  const input = {
    payMonth: "2026-12",
    paymentDate: "2026-12-25",
    premiumTiming: "next_month",
    payFromWalletId: null,
    withholdingSpecialDue: false,
    residentTaxSpecialDue: false,
    items: [
      { ...row, taxablePay: "" },
      { ...row, employeeId: "second", taxablePay: "不正" },
      { ...row, employeeId: "third", taxablePay: "250,000" },
    ],
  };
  const preview = payrollRunPreviewSchema.parse(input);
  expect(preview.items).toMatchObject([
    { employeeId: "worker", issues: [{ path: ["taxablePay"] }] },
    { employeeId: "second", issues: [{ path: ["taxablePay"] }] },
    { employeeId: "third", taxablePay: 250000n },
  ]);
  expect(payrollRunSchema.safeParse(input).success).toBe(false);
  expect(payrollRunPreviewSchema.safeParse({ ...input, paymentDate: "" }).success).toBe(false);
});

const pay = (
  summary: typeof input | undefined,
  taxablePay: bigint | null,
  correction = 0n,
  commuteAllowance: bigint | null = summary ? null : 0n,
) =>
  payForRow(
    employee,
    { ...row, taxablePay, commuteAllowance, salaryCorrection: correction },
    0,
    "2026-12",
    summary,
    [
      {
        id: "fixed",
        name: "固定手当",
        kind: "payment",
        fixed: true,
        amount: 9600n,
        taxable: true,
        socialInsurance: true,
        employmentInsurance: true,
        attendanceTreatment: "basis",
      },
    ],
    { mode: "calendar", days: 16, total: 31 },
  );

it("通勤手当は休日勤務を含む勤務日数を優先する", () => {
  const summary = { ...input, workedDays: 12 };
  expect(pay(summary, null).commutePay).toBe(6000n);
  expect(pay(input, null).commutePay).toBe(5000n);
});

it("月給の空欄は区分に応じた項目名を出す", () => {
  for (const kind of ["officer", "employee"] as const)
    expect(() =>
      payForRow({ ...employee, kind, payType: "monthly" }, row, 0, "2026-12", undefined, [], {
        mode: "calendar",
        days: 16,
        total: 31,
      }),
    ).toThrow(kind === "officer" ? "役員報酬を入力してください" : "基本給を入力してください");
});

it("勤怠の有無で手入力を排他にし、空欄と 0 円を区別する", () => {
  expect(() => pay(undefined, null)).toThrow("勤怠を取り込むか、基本給を入力してください");
  expect(() => pay(input, 0n)).toThrow("基本給は勤怠から計算しています");
  expect(() => pay(undefined, 0n, 0n, null)).toThrow("当月の通勤手当を入力してください");
  expect(() => pay(input, null, 0n, 0n)).toThrow("通勤手当は勤怠から計算しています");
  const typed = (commuteAllowance: unknown) =>
    payrollRunItemSchema.parse({
      employeeId: "worker",
      taxablePay: null,
      commuteAllowance,
      residentTax: "",
      incomeTaxAdjustment: "",
      socialInsuranceAdjustment: "",
      adjustmentNote: "",
    }).commuteAllowance;
  expect([typed(""), typed(null), typed("0"), typed("500")]).toEqual([null, null, 0n, 500n]);
  const manual = pay(undefined, 0n);
  expect(manual.basePay).toBe(0n);
  expect(manual.allowances.map((x) => x.name)).toEqual(["固定手当"]);
  expect(manual.wage?.targetMinutes).toBeNull();
});
it("根拠と固定的賃金を残し、訂正と在籍日数を割増に使わない", () => {
  const result = pay(input, null, 1000n);
  // 1200 × 152.5 + 訂正 1000、固定手当 9600 × 16 / 31、日額 500 × 10。
  expect(result).toMatchObject({ basePay: 184000n, commutePay: 5000n, fixedRemuneration: 211600n });
  expect(result.attendanceNotes?.[0]).toBe(
    "時給 1,200 円 × 基本給の対象 152 時間 30 分 = 183,000 円",
  );
  expect(result.attendanceNotes?.[1]).toContain("有給休暇 1 日");
  // (1200 / 60 + 9600 / 9600) × (360 × 1.25 + 120 × 1.35)
  expect(result.allowances.find((x) => x.name === "時間外等")?.amount).toBe(12852n);
  expect(result.allowances.find((x) => x.name === "有給休暇")).toMatchObject({
    amount: 12600n,
    fixed: false,
    taxable: true,
    socialInsurance: true,
    employmentInsurance: true,
  });
  expect(result.taxablePay).toBe(184000n + 4954n + 12600n + 12852n);
});
