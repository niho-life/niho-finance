import { expect, it } from "vitest";
import { addDays } from "@niho-finance/ledger";
import {
  calculateAttendanceMonth,
  calculateAttendance,
  calculateWage,
  attendanceProblems,
  type AttendanceMonthDay,
  type AttendanceMonthInput,
  type Workday,
} from "@niho-finance/payroll/attendance";

const monday = "2026-06-01";
const empty: Workday = { start: null, end: null, breaks: [] };
function shift(
  index: number,
  work = 480,
  from = 540,
  rest = work > 480 ? 60 : work > 360 ? 45 : 0,
): AttendanceMonthDay {
  const date = addDays(monday, index);
  const time = (minutes: number) =>
    new Date(Date.parse(`${date}T00:00:00+09:00`) + minutes * 60000).toISOString();
  return {
    date,
    day: {
      start: time(from),
      end: time(from + work + rest),
      breaks: rest ? [{ start: time(from + 180), end: time(from + 180 + rest) }] : [],
    },
    type: index % 7 === 6 ? "legal_holiday" : index % 7 === 5 ? "day_off" : "workday",
    scheduledMinutes: 480,
    employed: true,
    onLeave: false,
  };
}

function calculate(days: AttendanceMonthDay[], options: Partial<AttendanceMonthInput> = {}) {
  const result = calculateAttendanceMonth({
    days,
    period: { start: days[0]!.date, end: days.at(-1)!.date },
    weekStart: 0,
    weeklyLimitMinutes: 2400,
    overtimeExempt: false,
    averageWorkMinutes: 9600,
    now: new Date("2026-07-01T00:00:00+09:00"),
    ...options,
  });
  expect(attendanceProblems(result.summary)).toEqual([]);
  return result;
}

it("8 時間の境界と週の超過は重ねず、6 日目の休日勤務を数える", () => {
  const days = Array.from({ length: 6 }, (_, i) => shift(i, i === 0 ? 481 : 480));
  const result = calculate(days);
  expect(result.days.map((d) => d.overtimeMinutes)).toEqual([1, 0, 0, 0, 0, 480]);
  expect(result.summary).toMatchObject({
    workedMinutes: 2881,
    overtimeMinutes: 481,
    withinMinutes: 0,
    workedDays: 6,
    attendedDays: 5,
  });
  expect(calculate(days, { weeklyLimitMinutes: 2640 }).summary).toMatchObject({
    overtimeMinutes: 241,
    withinMinutes: 240,
  });
  expect(
    calculate(days, { period: { start: "2026-06-06", end: "2026-06-06" } }).summary,
  ).toMatchObject({ workedMinutes: 480, overtimeMinutes: 480, workedDays: 1 });
});

it("日曜起点と月曜起点は振替後の週を分ける", () => {
  const days = Array.from({ length: 7 }, (_, i) => shift(i));
  days[0]!.type = "legal_holiday";
  days[6]!.type = "workday";
  expect(calculate(days).summary).toMatchObject({
    holidayMinutes: 480,
    overtimeMinutes: 0,
    withinMinutes: 480,
  });
  expect(calculate(days, { weekStart: 1 }).summary).toMatchObject({
    holidayMinutes: 480,
    overtimeMinutes: 480,
    withinMinutes: 480,
    scheduledOvertimeMinutes: 480,
  });
});

it("短時間の所定超過と遅刻早退を別々に数える", () => {
  const days = [shift(0, 420), shift(1, 300)].map((row) => ({ ...row, scheduledMinutes: 360 }));
  expect(calculate(days).summary).toMatchObject({
    withinMinutes: 60,
    latenessMinutes: 60,
    overtimeMinutes: 0,
  });
});

it("法定休日の全日と土曜から日曜への深夜を暦日で分ける", () => {
  const holiday = shift(6, 1440, 0, 0);
  expect(calculate([holiday]).summary).toMatchObject({
    workedMinutes: 1440,
    holidayMinutes: 1440,
    nightMinutes: 420,
    overtimeMinutes: 0,
  });
  const result = calculate([shift(5, 480, 21 * 60, 0), { ...holiday, day: empty }]);
  expect(result.days).toMatchObject([
    { workedMinutes: 180, nightMinutes: 120, withinMinutes: 180 },
    { workedMinutes: 300, holidayMinutes: 300, nightMinutes: 300 },
  ]);
  expect(result.summary).toMatchObject({
    workedDays: 1,
    workedMinutes: 480,
    nightMinutes: 420,
    holidayMinutes: 300,
  });
});

it("日曜の勤務の翌日分は月曜の 8 時間に加える", () => {
  const days = [shift(6, 300, 22 * 60), shift(7)];
  const result = calculate(days);
  expect(result.days).toMatchObject([
    { holidayMinutes: 120, nightMinutes: 120 },
    { workedMinutes: 660, nightMinutes: 180, overtimeMinutes: 180 },
  ]);
  expect(
    calculate(days, { period: { start: "2026-06-08", end: "2026-06-08" } }).summary,
  ).toMatchObject({
    workedMinutes: 660,
    nightMinutes: 180,
    holidayMinutes: 0,
    overtimeMinutes: 180,
  });
  expect(calculate(days, { overtimeExempt: true }).summary).toMatchObject({
    workedMinutes: 780,
    nightMinutes: 300,
    holidayMinutes: 0,
    overtimeMinutes: 0,
    withinMinutes: 0,
    latenessMinutes: 0,
  });
});

it("22 時と 5 時の境目で秒を落とし、休憩を除く", () => {
  const day = {
    start: "2026-06-01T21:59:59+09:00",
    end: "2026-06-02T05:00:59+09:00",
    breaks: [{ start: "2026-06-01T22:00:59+09:00", end: "2026-06-01T22:45:01+09:00" }],
  };
  expect(calculate([{ ...shift(0), day }]).summary).toMatchObject({
    workedMinutes: 376,
    nightMinutes: 375,
    latenessMinutes: 104,
  });
});

it("時間外 60 時間ちょうどと 1 分超", () => {
  const days = Array.from({ length: 5 }, (_, i) => shift(i, 1200));
  expect(calculate(days).summary.over60Minutes).toBe(0);
  days[4] = shift(4, 1201);
  expect(calculate(days).summary.over60Minutes).toBe(1);
});

it("半日と全日の休暇、休業、入退社月の分母", () => {
  const leave = (index: number, reason?: Workday["leave"]) => ({
    ...shift(index),
    day: { ...empty, leave: reason },
    recorded: !!reason,
    type: "workday" as const,
  });
  const days = [
    { ...leave(0), employed: false },
    {
      ...shift(1, 240),
      scheduledMinutes: 481,
      day: { ...shift(1, 240).day, leave: "half_paid_leave" as const },
    },
    leave(2, "half_paid_leave"),
    leave(3, "absence"),
    leave(4, "compensatory_leave"),
    leave(5, "special_leave"),
    leave(6, "paid_leave"),
    { ...leave(7), onLeave: true },
    { ...leave(8), employed: false },
  ];
  const result = calculate(days);
  expect(result.reasons).toEqual([]);
  expect(result.days[1]?.scheduledMinutes).toBe(240);
  expect(result.summary).toMatchObject({
    scheduledDays: 9,
    attendedDays: 0.5,
    paidLeaveDays: 3,
    absentDays: 3.5,
    workedDays: 1,
    latenessMinutes: 0,
  });
});

it("過去の未記録、理由なし、承認待ちと未退勤を止め、休憩不足・休日の休暇・法定休日なしを知らせる", () => {
  const result = calculate([
    { ...shift(0), day: empty },
    { ...shift(1), day: empty, recorded: true },
    { ...shift(2), pending: true, day: { ...shift(2).day, end: null } },
    shift(3, 480, 540, 0),
    { ...shift(5), day: { ...empty, leave: "paid_leave" } },
  ]);
  expect(result.reasons).toEqual([
    expect.stringContaining("記録がありません"),
    expect.stringContaining("区分"),
    expect.stringContaining("退勤"),
    expect.stringContaining("24 時間"),
    expect.stringContaining("承認待ち"),
  ]);
  expect(result.warnings).toEqual([
    expect.stringContaining("休憩"),
    expect.stringContaining("休暇"),
    expect.stringContaining("法定休日"),
  ]);
});

it.each([
  { scheduled: 360, within: 300, scheduledOvertime: 60, premium: 7800n },
  { scheduled: 420, within: 0, scheduledOvertime: 120, premium: 600n },
])(
  "所定 $scheduled 分の週6日勤務で法定内と所定内の時間外を日別に分ける",
  ({ scheduled, within, scheduledOvertime, premium }) => {
    const days = Array.from({ length: 6 }, (_, i) => ({
      ...shift(i, 420),
      type: "workday" as const,
      scheduledMinutes: scheduled,
    }));
    const { summary } = calculate(days);
    expect(summary).toMatchObject({
      withinMinutes: within,
      overtimeMinutes: 120,
      scheduledOvertimeMinutes: scheduledOvertime,
    });
    const daily = {
      payType: "daily",
      unitPay: BigInt(scheduled) * 20n,
      dailyWorkMinutes: scheduled,
      commuteDaily: false,
    } as const;
    expect(calculateAttendance("2026-06", summary, 192000n, 0n).premium).toBe(premium);
    expect(calculateAttendance("2026-06", summary, 0n, 0n, daily).premium).toBe(premium);
    const hourly = { ...daily, payType: "hourly" as const, unitPay: 1200n };
    expect(calculateWage(hourly, summary)?.basePay).toBe(48000n);
    expect(calculateAttendance("2026-06", summary, 0n, 0n, hourly).premium).toBe(3000n);
  },
);

it("法定休日からの勤務だけで出勤とし、終日の休暇を止める", () => {
  const carry = shift(6, 240, 1320);
  const next = { ...shift(7), day: empty, recorded: true };
  const result = calculate([carry, next]);
  expect(result.summary).toMatchObject({ workedDays: 1, attendedDays: 1, latenessMinutes: 360 });
  expect(result.reasons).toEqual([]);
  expect(result.warnings).toContain("2026-06-08 前日から続く勤務だけです");
  for (const leave of ["absence", "paid_leave", "special_leave", "compensatory_leave"] as const)
    expect(calculate([carry, { ...next, day: { ...empty, leave } }]).reasons).toContain(
      "2026-06-08 前日から続く勤務と休暇が重なっています",
    );
  const half = calculate([carry, { ...next, day: { ...empty, leave: "half_paid_leave" } }]);
  expect(half.reasons).toEqual([]);
  expect(half.summary).toMatchObject({
    attendedDays: 0.5,
    paidLeaveDays: 0.5,
    latenessMinutes: 120,
  });
});

it("管理監督者の日給では休日と所定外を通常賃金で払う", () => {
  const days = [shift(4, 540), shift(5), shift(6)];
  const { summary } = calculate(days, { overtimeExempt: true, payType: "daily" });
  expect(summary).toMatchObject({
    withinMinutes: 1020,
    overtimeMinutes: 0,
    holidayMinutes: 0,
    scheduledOvertimeMinutes: 0,
  });
  expect(
    calculateAttendance("2026-06", summary, 0n, 0n, {
      payType: "daily",
      unitPay: 8000n,
      dailyWorkMinutes: 480,
      commuteDaily: false,
    }).premium,
  ).toBe(17000n);
});

it("時間単位は所定だけを減らし、実労働と有給分を分ける", () => {
  const row = shift(0, 360);
  row.day.leaveMinutes = 120;
  const result = calculate([row]);
  expect(result.days[0]?.scheduledMinutes).toBe(360);
  expect(
    calculateWage(
      { payType: "daily", unitPay: 9600n, dailyWorkMinutes: 480, commuteDaily: false },
      result.summary,
    ),
  ).toMatchObject({ basePay: 7200n, paidLeave: 2400n });
  expect(result.summary).toMatchObject({
    workedMinutes: 360,
    paidLeaveMinutes: 120,
    paidLeaveDays: 0,
    latenessMinutes: 0,
    attendedDays: 1,
  });
  expect(result.reasons).toEqual([]);
});

it("所定を超えて切り上げた時間単位は、所定分までを有給分にする", () => {
  const row = shift(0, 60);
  row.scheduledMinutes = 450;
  row.day.leaveMinutes = 480;
  const { summary } = calculate([row]);
  expect(summary).toMatchObject({ paidLeaveMinutes: 450, workedLeaveMinutes: 450 });
  expect(
    calculateWage(
      { payType: "daily", unitPay: 15000n, dailyWorkMinutes: 450, commuteDaily: false },
      summary,
    ),
  ).toMatchObject({ basePay: 0n, paidLeave: 15000n });
});

it("特別休暇の賃金区分と代休の控除を分け、休日割増を残す", () => {
  const days = [shift(0), shift(1), shift(2), shift(6)];
  days[0]!.day = { ...empty, leave: "special_leave", specialLeavePaid: true };
  days[1]!.day = { ...empty, leave: "special_leave", specialLeavePaid: false };
  days[2]!.day = { ...empty, leave: "compensatory_leave" };
  expect(calculate(days).summary).toMatchObject({
    paidLeaveDays: 1,
    absentDays: 2,
    holidayMinutes: 480,
    workedDays: 1,
  });
});
