import { expect, it } from "vitest";
import { runOperation } from "../src/operation";
import { attendancePart } from "../src/attendance/part";

const day = {
  date: "2026-06-01",
  type: "workday",
  start: "09:00",
  end: "18:00",
  breaks: [{ start: "12:00", end: "13:00" }],
};
const month = {
  period: { start: day.date, end: day.date },
  weekStart: 1,
  scheduledMinutes: 480,
  averageWorkMinutes: 9600,
  days: [day],
};
const monthly = { type: "monthly", basePay: 320000 };
const daily = { type: "daily", unitPay: 9600, dailyWorkMinutes: 480 };
const hourly = { type: "hourly", unitPay: 1200, dailyWorkMinutes: 480 };

function run(name: string, input: unknown) {
  const output = runOperation(attendancePart, name, input);
  if ("error" in output) throw new Error(JSON.stringify(output.error));
  return output.result;
}

function invalid(name: string, input: unknown, field: string, code = "INVALID_INPUT") {
  const output = runOperation(attendancePart, name, input);
  expect(output).toMatchObject({ error: { code, errors: [{ field }] } });
  if (!("error" in output)) throw new Error("Expected an input error");
  return output.error.errors[0]!.message;
}

it("passes the JSON summary to pay, including half days and hours of leave", () => {
  const result = run("month", {
    ...month,
    period: { start: day.date, end: "2026-06-02" },
    days: [
      { ...day, leave: "half_paid_leave", end: "13:00", breaks: [] },
      { ...day, date: "2026-06-02", leaveMinutes: 60, end: "17:00" },
    ],
  }) as { summary: object };
  const summary: unknown = JSON.parse(JSON.stringify(result.summary));
  expect(summary).toMatchObject({
    workedDays: "2",
    attendedDays: "1.5",
    paidLeaveDays: "0.5",
    paidLeaveMinutes: 60,
    workedLeaveMinutes: 60,
  });
  for (const wage of [daily, hourly]) {
    expect(run("pay", { month: "2026-06", summary, wage })).toMatchObject({
      basePay: 13200,
      premiumBase: 0,
      payLines: [{ key: "paid_leave", amount: 6000 }],
      payLinesTotal: 6000,
    });
  }
  expect(run("pay", { month: "2026-06", summary, wage: monthly })).toMatchObject({ payLines: [] });
});

it("includes the days before the period in weekly overtime and checks their records", () => {
  const days = Array.from({ length: 6 }, (_, i) => ({ ...day, date: "2026-06-0" + (i + 1) }));
  const input = {
    ...month,
    period: { start: "2026-06-06", end: "2026-06-06" },
    days: days.reverse(),
  };
  expect(run("month", input)).toMatchObject({
    summary: { workedMinutes: 480, overtimeMinutes: 480 },
    warnings: [],
  });
  expect(
    run("month", { ...input, days: [...days, { date: "2026-06-07", type: "day_off" }] }),
  ).toMatchObject({
    warnings: [{ date: day.date, message: "この日からの週に法定休日がありません" }],
  });
  expect(
    run("month", { ...input, days: [...days.slice(0, 5), { date: day.date, type: "workday" }] }),
  ).toMatchObject({
    summary: null,
    problems: [{ date: day.date, message: "勤務の記録がありません" }],
  });
  expect(invalid("month", { ...input, days: days.slice(0, 5) }, "days")).toContain(day.date);
});

it("checks dates, the following day and missing clock-ins", () => {
  expect(invalid("month", { ...month, days: [] }, "days")).toContain(day.date);
  invalid("month", { ...month, days: [day, day] }, "days.1.date");
  invalid("month", { ...month, days: [day, { ...day, date: "2026-06-03" }] }, "days.1.date");
  expect(invalid("month", { ...month, days: [{ ...day, end: "24:01" }] }, "days")).toContain(
    "2026-06-02",
  );
  for (const record of [{ end: "18:00" }, { breaks: day.breaks }])
    invalid(
      "month",
      { ...month, days: [{ date: day.date, type: "workday", ...record }] },
      "days.0.start",
    );
  invalid("month", { ...month, days: [{ ...day, start: "48:01" }] }, "days.0.start");
  invalid(
    "month",
    { ...month, days: [{ ...day, specialLeavePaid: true }] },
    "days.0.specialLeavePaid",
  );
  invalid("month", { ...month, days: [{ ...day, note: "" }] }, "days.0.note");
});

it("reports missing punches and overlap without issuing a summary", () => {
  const input = {
    ...month,
    period: { start: day.date, end: "2026-06-03" },
    days: [
      { ...day, end: "25:00" },
      { ...day, date: "2026-06-02", start: "00:30", breaks: [{ start: "12:00" }] },
      { ...day, date: "2026-06-03", end: undefined },
    ],
  };
  expect(run("month", input)).toMatchObject({
    summary: null,
    problems: [
      { date: "2026-06-02", message: "休憩終了の記録がありません" },
      { date: "2026-06-02", message: "前の日の勤務と時刻が重なっています" },
      { date: "2026-06-02", message: "時刻が重なっています" },
      { date: "2026-06-03", message: "退勤の記録がありません" },
    ],
  });
});

it("splits night work across a legal holiday and keeps night minutes for managers", () => {
  const input = {
    ...month,
    weekStart: 0,
    period: { start: "2026-06-07", end: "2026-06-08" },
    days: [
      { date: "2026-06-07", type: "legal_holiday", start: "22:00", end: "26:00" },
      { date: "2026-06-08", type: "workday" },
    ],
  };
  expect(run("month", input)).toMatchObject({
    summary: { holidayMinutes: 120, nightMinutes: 240 },
    days: [{ workedMinutes: 120 }, { workedMinutes: 120 }],
  });
  expect(run("month", { ...input, overtimeExempt: true })).toMatchObject({
    summary: { holidayMinutes: 0, nightMinutes: 240, overtimeMinutes: 0 },
  });
});

it("applies the allowance exclusion and offsets only overtime", () => {
  const { summary } = run("month", { ...month, days: [{ ...day, end: "19:00" }] }) as {
    summary: object;
  };
  const input = { month: "2026-06", summary, wage: monthly, fixedOvertimePay: 1000 };
  expect(run("pay", { ...input, allowances: [{ amount: 64000 }] })).toMatchObject({
    premiumBase: 384000,
    payLines: [{ key: "overtime", amount: 2000 }],
  });
  expect(
    run("pay", { ...input, allowances: [{ amount: 64000, excludedAs: "family" }] }),
  ).toMatchObject({ premiumBase: 320000, payLines: [{ key: "overtime", amount: 1500 }] });
  expect(run("pay", { ...input, fixedOvertimePay: 2500 })).toMatchObject({ payLines: [] });
  invalid("pay", { ...input, month: "2023-03" }, "month", "UNSUPPORTED_PERIOD");
  invalid(
    "pay",
    { ...input, summary: { ...summary, workedMinutes: null }, wage: hourly },
    "summary.workedMinutes",
  );
  invalid("pay", { ...input, summary: { ...summary, over60Minutes: 1 } }, "summary");
  invalid("pay", { ...input, summary: { ...summary, paidLeaveDays: 0 } }, "summary.paidLeaveDays");
  invalid("pay", { ...input, wage: daily, absenceBase: 0 }, "absenceBase");
});

it("checks the full calendar period and gives legal holidays priority", () => {
  const input = {
    start: "2022-01-01",
    weekdays: [1, 2, 3, 4, 5],
    legalHoliday: 0,
    publicHolidaysOff: true,
    scheduledMinutes: 480,
  };
  const { days } = run("calendar", input) as { days: unknown[] };
  expect(days.slice(0, 2)).toEqual([
    { date: "2022-01-01", type: "day_off", publicHoliday: true },
    { date: "2022-01-02", type: "legal_holiday", publicHoliday: false },
  ]);
  invalid("calendar", { ...input, start: "2099-01-02" }, "start", "UNSUPPORTED_PERIOD");
  invalid("calendar", { ...input, weekdays: [1, 1] }, "weekdays");
});

it("rounds the average up and checks history and agreement limits", () => {
  const current = { month: "2026-06", overtimeMinutes: 4801, holidayMinutes: 0 };
  const previous = { ...current, month: "2026-05", overtimeMinutes: 4800 };
  const input = {
    month: current.month,
    history: [current, previous],
    agreement: { startMonth: 4, specialClause: true },
  };
  expect(run("overtime-limit", input)).toMatchObject({
    over: true,
    warnings: [
      { kind: "monthly" },
      { kind: "combined" },
      {
        kind: "average",
        months: 2,
        value: 4801,
        unit: "minutes",
        message: "直近2か月の平均 80時間1分 · 超過",
      },
    ],
  });
  invalid("overtime-limit", { ...input, history: [previous] }, "history");
  invalid("overtime-limit", { ...input, history: [current, current] }, "history.1.month");
  invalid(
    "overtime-limit",
    { ...input, history: [current, { ...current, month: "2026-07" }] },
    "history.1.month",
  );
  invalid(
    "overtime-limit",
    { ...input, agreement: { ...input.agreement, monthlyLimitMinutes: 6000 } },
    "agreement.monthlyLimitMinutes",
  );
});

it("counts only leave taken through the date and returns shortages in days and minutes", () => {
  const input = {
    asOf: "2026-06-30",
    hiredOn: "2025-01-01",
    weekdays: 5,
    weeklyMinutes: 2400,
    dayMinutes: 480,
    grants: [{ baseOn: "2025-07-01", days: "10" }],
    uses: [
      { date: "2026-06-01", leave: "half_paid_leave" },
      { date: "2026-06-02", minutes: 60 },
      { date: "2026-07-01", leave: "paid_leave" },
    ],
  };
  expect(run("paid-leave", input)).toMatchObject({
    remainingDays: "8.5",
    remainingMinutes: 420,
    fiveDays: [{ takenDays: "0.5", remainingDays: "4.5", met: false }],
    nextGrant: { days: "11" },
  });
  expect(run("paid-leave", { ...input, grants: [] })).toMatchObject({
    shortages: [
      { date: "2026-06-01", days: "0.5" },
      { date: "2026-06-02", days: "0", minutes: 60 },
    ],
  });
  invalid(
    "paid-leave",
    { ...input, grants: [{ ...input.grants[0], openingUsed: "1" }] },
    "grants.0.openingUsed",
  );
  invalid("paid-leave", { ...input, dayMinutes: 481 }, "dayMinutes");
});
