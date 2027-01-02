import { attendanceOf } from "../src/snapshot";
import { expect, it } from "vitest";
import {
  calculateAttendance,
  calculateWage,
  comparableWage,
  dailyCommute,
  payRevisionCandidate,
  type AttendanceInput,
  type WageTerms,
} from "../src";

const hourly = {
  payType: "hourly",
  unitPay: 1200n,
  dailyWorkMinutes: 480,
  commuteDaily: true,
} as const;
const daily = { ...hourly, payType: "daily", unitPay: 9600n } as const;
const regular = {
  workedMinutes: 9600,
  attendedDays: 20,
  scheduledDays: 20,
  absentDays: 0,
  withinMinutes: 0,
  overtimeMinutes: 0,
  over60Minutes: 0,
  holidayMinutes: 0,
  nightMinutes: 0,
  paidLeaveDays: 0,
  paidLeaveMinutes: 0,
  latenessMinutes: 0,
  averageWorkMinutes: 9600,
};
function pay(terms: WageTerms, patch: Partial<AttendanceInput>, fixed = 0n) {
  const input = { ...regular, ...patch };
  return {
    ...calculateWage(terms, input),
    ...calculateAttendance("2026-12", input, fixed, 0n, terms),
  };
}

it("時給は法定内を含む実働だけを基本給にする", () => {
  // 1200 × 160、法定内 1 時間と遅刻 30 分は総労働時間に反映済み。
  expect(pay(hourly, {})).toMatchObject({ basePay: 192000n, premium: 0n });
  expect(pay(hourly, { withinMinutes: 60, latenessMinutes: 30, absentDays: 1 })).toMatchObject({
    basePay: 192000n,
    premium: 0n,
    deduction: 0n,
  });
  expect(calculateWage(hourly, { ...regular, workedMinutes: null })).toBeNull();
});

it("時給の割増は区分ごとに丸める", () => {
  // 1200 × 60 × 1.25、61 時間目は 1200 × 1.5。
  expect(pay(hourly, { workedMinutes: 13200, overtimeMinutes: 3600 })).toMatchObject({
    basePay: 192000n,
    overtime: 90000n,
  });
  expect(
    pay(hourly, { workedMinutes: 13260, overtimeMinutes: 3660, over60Minutes: 60 }),
  ).toMatchObject({ basePay: 192000n, overtime: 91800n });
  // 1200 × 1.35 と 1200 × 0.25。深夜は休日に重ねる。
  expect(pay(hourly, { workedMinutes: 9660, holidayMinutes: 60, nightMinutes: 60 })).toMatchObject({
    basePay: 192000n,
    holiday: 1620n,
    night: 300n,
    premium: 1920n,
  });
  // (1200 / 60 + 4800 / 9600) × 2 × 1.25 = 51.25、深夜は 10.25。
  expect(pay(hourly, { overtimeMinutes: 2, nightMinutes: 2 }, 4800n)).toMatchObject({
    overtime: 51n,
    night: 10n,
    premium: 61n,
  });
  // (1200 / 60 + 9600 / 9600) × 2 × 1.25 = 52.5。
  expect(pay(hourly, { overtimeMinutes: 2 }, 9600n).overtime).toBe(53n);
});

it("時給・日給の有休は日と時間を足してから切り上げる", () => {
  // 1200 × (8 + 2.5) = 9600 × (1 + 150 / 480)
  for (const terms of [hourly, daily])
    expect(pay(terms, { paidLeaveDays: 1, paidLeaveMinutes: 150 }).paidLeave).toBe(12600n);
  // 1001 × 1 / 60 = 16.68…、1001 × 60 / 60 = 1001。
  const odd = { ...hourly, unitPay: 1001n };
  expect(pay(odd, { workedMinutes: 1, paidLeaveMinutes: 1 })).toMatchObject({
    basePay: 17n,
    paidLeave: 17n,
  });
  expect(pay(odd, { workedMinutes: 60, paidLeaveMinutes: 60 })).toMatchObject({
    basePay: 1001n,
    paidLeave: 1001n,
  });
  // 1001 × (0.5 + 1 / 480) = 502.58…、遅刻 1 分は 2.08…。
  expect(
    pay(
      { ...daily, unitPay: 1001n },
      { attendedDays: 0.5, paidLeaveDays: 0.5, paidLeaveMinutes: 1, latenessMinutes: 1 },
    ),
  ).toMatchObject({ basePay: 501n, paidLeave: 503n, deduction: 2n });
});

it("日給は半日、法定内・法定外・遅刻を別に計算し欠勤を引かない", () => {
  // 9600 × 19.5 = 187200、分単価 20 × 30、20 × 60 × 1.25、20 × 15。
  expect(
    pay(daily, {
      workedMinutes: null,
      attendedDays: 19.5,
      absentDays: 0.5,
      withinMinutes: 30,
      overtimeMinutes: 60,
      latenessMinutes: 15,
    }),
  ).toMatchObject({ basePay: 187200n, within: 600n, overtime: 1500n, deduction: 300n });
  // 500 × 20 日、0 日なら 0 円。
  expect(dailyCommute(500n, 19.5)).toBe(10000n);
  expect(dailyCommute(500n, 0)).toBe(0n);
});

it("改定の比較額は実績に依存せず単価に比例する", () => {
  // 1200 × 8 × 20、9600 × 20。単価が倍でも所定が半分なら同じ。
  expect(comparableWage(daily)).toBe(192000n);
  expect(comparableWage({ ...hourly, unitPay: 2400n, dailyWorkMinutes: 240 })).toBe(192000n);
  const rows = (terms: WageTerms) =>
    (["2026-04", "2026-05", "2026-06", "2026-07"] as const).map((month, index) => ({
      month,
      fixed: comparableWage(index ? terms : hourly),
      total: index ? 360000n + BigInt(index) * 10000n : 192000n,
      health: 190000n,
      pension: 190000n,
      baseDays: null,
      prorated: false,
    }));
  expect(payRevisionCandidate("2026-07", rows(hourly), "14")).toBeNull();
  expect(payRevisionCandidate("2026-07", rows({ ...hourly, unitPay: 2400n }), "14")).toMatchObject({
    average: 380000n,
    baseDaysMissing: true,
  });
});

it("60時間超を含む所定内の時間外は100%だけ引いて丸め、固定残業代を充当する", () => {
  const input = {
    ...regular,
    workedMinutes: 13201,
    overtimeMinutes: 3601,
    over60Minutes: 1,
    scheduledOvertimeMinutes: 1,
  };
  expect(
    calculateAttendance("2026-12", input, 0n, 90000n, { ...daily, unitPay: 9601n }),
  ).toMatchObject({ overtime: 90019n, overtimeDifference: 19n });
  expect(attendanceOf(input, "attendance").scheduledOvertimeMinutes).toBe(1);
  expect(attendanceOf(regular, "attendance").scheduledOvertimeMinutes).toBe(0);
  expect(() => attendanceOf({ ...input, scheduledOvertimeMinutes: 3602 }, "attendance")).toThrow();
});
