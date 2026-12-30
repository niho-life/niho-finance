import { describe, expect, it } from "vitest";
import {
  attendanceMinutes,
  calculateAttendance,
  attendanceProblems,
  attendanceNotices,
  attendanceDays,
  attendanceHeaders,
  openItems,
  sameMapping,
  suggestMapping,
  decisionHeaders,
  headerRow,
  doubleCountWarnings,
  type TimeFormat,
} from "../src";

describe("勤怠から割増と控除を算出", () => {
  it("normalizes hours and minutes without floating point rounding", () => {
    expect(["6時間", "6h", "６：３０", "6.5"].map((value) => attendanceMinutes(value))).toEqual([
      360, 360, 390, 390,
    ]);
    expect(["6:60", "6.5.1", "-3h", "時間"].map((value) => attendanceMinutes(value))).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("keeps exactly 60 hours at the regular overtime rate and never offsets other premiums", () => {
    const result = calculateAttendance(
      "2026-12",
      {
        workedMinutes: null,
        paidLeaveDays: 0,
        paidLeaveMinutes: 0,
        withinMinutes: 0,
        scheduledDays: 20,
        attendedDays: 20,
        absentDays: 0,
        latenessMinutes: 0,
        overtimeMinutes: 3600,
        over60Minutes: 0,
        holidayMinutes: 0,
        nightMinutes: 60,
        averageWorkMinutes: 9600,
      },
      320_000n,
      150_000n,
    );
    expect(result.rates.id).toBe("japan-attendance-minimum-2023-04");
    expect(result).toMatchObject({
      overtime: 150_000n,
      overtimeDifference: 0n,
      night: 500n,
      premium: 500n,
    });
  });

  it("charges the 60-hour boundary, applies fixed overtime only to overtime, and adds overlapping night pay", () => {
    const result = calculateAttendance(
      "2026-12",
      {
        workedMinutes: null,
        paidLeaveDays: 0,
        paidLeaveMinutes: 0,
        withinMinutes: 0,
        scheduledDays: 20,
        attendedDays: 19,
        absentDays: 1,
        latenessMinutes: 30,
        overtimeMinutes: 3660,
        over60Minutes: 60,
        holidayMinutes: 60,
        nightMinutes: 60,
        averageWorkMinutes: 9600,
      },
      320000n,
      10000n,
    );
    expect(result).toMatchObject({
      overtime: 153000n,
      overtimeDifference: 143000n,
      holiday: 2700n,
      night: 500n,
      premium: 146200n,
      deduction: 17000n,
    });
  });
});

const input = {
  scheduledDays: 20,
  attendedDays: 19,
  absentDays: 0.5,
  paidLeaveDays: 0.5,
  paidLeaveMinutes: 30,
  workedMinutes: 9600,
  withinMinutes: 1,
  overtimeMinutes: 60,
  over60Minutes: 0,
  holidayMinutes: 60,
  nightMinutes: 30,
  averageWorkMinutes: 9600,
  latenessMinutes: 0,
};
describe("勤怠の読み方", () => {
  it.each(["decimal", "minutes", "clock"] as const)("共通の単位 %s", (format) => {
    expect(
      [
        "１６０：３０",
        "160時間30分",
        "160時間",
        "30分",
        "160h",
        "",
        "-",
        "ー",
        "—",
        "744:00",
        "744:01",
        "0:60",
      ].map((value) => attendanceMinutes(value, format)),
    ).toEqual([9630, 9630, 9600, 30, 9600, 0, 0, 0, 0, 44640, null, null]);
  });
  it.each<[TimeFormat, string, number | null]>([
    ["decimal", "160.33", 9620],
    ["decimal", "6.51", 391],
    ["decimal", "0.025", 2],
    ["decimal", "744.001", null],
    ["clock", "160.30", 9630],
    ["clock", "160", 9600],
    ["clock", "160.3", null],
    ["clock", "160.60", null],
    ["clock", "744.00", 44640],
    ["minutes", "9,630", 9630],
    ["minutes", "9,63", null],
    ["minutes", "160.0", null],
    ["minutes", "44,640", 44640],
    ["minutes", "44641", null],
  ])("%s は %s を分に換算する", (format, value, expected) =>
    expect(attendanceMinutes(value, format)).toBe(expected),
  );
  it("半日単位で検査し、休日出勤を許す", () => {
    expect(["20", "19.5", "20日", "20.0", "19.1", "31.5"].map(attendanceDays)).toEqual([
      20,
      19.5,
      20,
      20,
      null,
      null,
    ]);
    expect(attendanceProblems({ ...input, attendedDays: 21 })).toEqual([]);
    expect(attendanceNotices({ ...input, attendedDays: 18.5 })).toEqual([
      "出勤・欠勤・有休の合計が、所定労働日数より 0.5 日少なくなっています",
    ]);
    for (const invalid of [
      { scheduledDays: 0 },
      { attendedDays: 31 },
      { paidLeaveDays: 0.1 },
      { workedMinutes: 120 },
      { workedMinutes: 121, nightMinutes: 122 },
      { over60Minutes: 1 },
      { averageWorkMinutes: 0 },
    ])
      expect(attendanceProblems({ ...input, ...invalid })).not.toHaveLength(0);
  });
  it("半日欠勤と法定内残業を別に計算する", () => {
    expect(calculateAttendance("2026-12", input, 320000n, 5000n)).toMatchObject({
      within: 33n,
      overtimeDifference: 0n,
      holiday: 2700n,
      night: 250n,
      premium: 2983n,
      deduction: 8000n,
    });
  });
});

describe("列の対応", () => {
  it("先頭 5 行の最多の行を使い、同数なら先の行を選ぶ", () => {
    expect(
      headerRow([
        ["見出し"],
        ["氏名", "出勤日数"],
        ["氏名", "出勤日数"],
        [],
        [],
        ["氏名", "出勤日数", "欠勤日数"],
      ]),
    ).toBe(1);
    const headers = attendanceHeaders([
      "姓",
      "名",
      "社員番号",
      "出勤 日数",
      "残業時間",
      "残業時間",
      "深夜労働時間",
      "深夜残業時間",
      "休日時間",
      "遅刻時間",
      "早退時間",
      "６０時間超（時間）",
    ]);
    expect(headers[5]).toBe("残業時間（2 つ目）");
    expect(suggestMapping(headers).fields).toMatchObject({
      employee: ["姓", "名"],
      attendedDays: ["出勤日数"],
      overtimeMinutes: [],
      nightMinutes: ["深夜労働時間"],
      latenessMinutes: ["遅刻時間", "早退時間"],
      over60Minutes: ["60時間超(時間)"],
    });
    expect(
      decisionHeaders(headers, [
        ["", "", "", "", "0", "0:00", "", "0:05", ""],
        ["", "", "", "", "1", "", "", "0", "0"],
      ]),
    ).toEqual(["残業時間", "深夜残業時間"]);
  });
  it("前回の列が無いまま、または新しい列を決めないまま進めない", () => {
    const mapping = suggestMapping(["氏名", "出勤日数", "遅刻時間", "早退時間"]);
    const headers = ["氏名", "出勤日数", "遅刻時間", "法定内残業"];
    expect(openItems(mapping, headers, ["遅刻時間", "法定内残業"], new Set(["遅刻時間"]))).toEqual({
      required: [],
      missing: ["latenessMinutes"],
      ambiguous: ["法定内残業"],
      timeFormat: true,
    });
    mapping.fields.latenessMinutes = ["遅刻時間"];
    mapping.fields.withinMinutes = ["法定内残業"];
    mapping.timeFormat = "decimal";
    expect(openItems(mapping, headers, ["遅刻時間", "法定内残業"], new Set())).toEqual({
      required: [],
      missing: [],
      ambiguous: [],
      timeFormat: false,
    });
  });
  it("対応は、項目と使わない列の並び順によらず比べる", () => {
    const mapping = { ...suggestMapping(["氏名", "出勤日数"]), ignored: ["残業", "早出"] };
    const stored = {
      timeFormat: null,
      ignored: ["早出", "残業"],
      fields: Object.fromEntries(Object.entries(mapping.fields).reverse()) as typeof mapping.fields,
    };
    expect(sameMapping(stored, mapping)).toBe(true);
    expect(sameMapping({ ...stored, timeFormat: "clock" }, mapping)).toBe(false);
    expect(sameMapping(undefined, mapping)).toBe(false);
  });
  it("括弧書きと全行の合計を警告する", () => {
    const headers = attendanceHeaders(["残業", "残業（深夜）", "早出"]);
    const mapping = suggestMapping(headers);
    mapping.fields.overtimeMinutes = headers;
    const warnings = doubleCountWarnings(mapping, headers, [
      ["3:00", "1:00", "2:00"],
      ["4:00", "1:00", "3:00"],
    ]);
    expect(warnings).toHaveLength(2);
    expect(doubleCountWarnings(mapping, headers, [["0", "0", "0"]])).toHaveLength(1);
  });
});
