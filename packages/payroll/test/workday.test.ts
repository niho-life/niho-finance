import { describe, expect, it } from "vitest";
import { addDays } from "@niho-finance/ledger";
import {
  applyPunch,
  dayProblems,
  isPublicHoliday,
  isScheduledDay,
  monthOfWorkDate,
  nextPunches,
  punchState,
  workDateOf,
  workedMinutes,
  workPeriod,
  type Workday,
} from "../src";

const empty: Workday = { start: null, end: null, breaks: [] };
const at = (time: string) => new Date(`2026-12-01T${time}+09:00`);
const now = at("23:59:59");

describe("勤怠", () => {
  it("打刻の順序を守り、休憩を繰り返せる", () => {
    expect(nextPunches(punchState(empty))).toEqual(["clock_in"]);
    expect(() => applyPunch(empty, "clock_out", now)).toThrow("出勤");
    const working = applyPunch(empty, "clock_in", at("09:00:00"));
    expect(nextPunches(punchState(working))).toEqual(["break_start", "clock_out"]);
    expect(() => applyPunch(working, "clock_in", now)).toThrow("勤務中");
    const rest = applyPunch(working, "break_start", at("12:00:00"));
    expect(nextPunches(punchState(rest))).toEqual(["break_end"]);
    expect(() => applyPunch(rest, "clock_out", now)).toThrow("休憩終了");
    expect(() => applyPunch(rest, "break_end", at("11:59:59"))).toThrow("早い");
    const resumed = applyPunch(rest, "break_end", at("12:30:00"));
    const second = applyPunch(resumed, "break_start", at("15:00:00"));
    const done = applyPunch(
      applyPunch(second, "break_end", at("15:30:00")),
      "clock_out",
      at("18:00:00"),
    );
    expect(nextPunches(punchState(done))).toEqual([]);
    expect(() => applyPunch(done, "clock_in", now)).toThrow("退勤済み");
    expect(workedMinutes(done)).toEqual({ total: 540, break: 60, worked: 480 });
    expect(dayProblems(done, { now })).toEqual([]);
  });

  it("各端点の秒を落とす。経過秒の切り捨てや日単位の丸めをしない", () => {
    expect(
      workedMinutes({
        start: at("09:00:59").toISOString(),
        end: at("18:02:01").toISOString(),
        breaks: [{ start: at("12:00:59").toISOString(), end: at("13:01:00").toISOString() }],
      }),
    ).toEqual({ total: 542, break: 61, worked: 481 });
  });

  it("日本時間の翌日も出勤から24時間までは同じ勤務日", () => {
    const start = at("23:59:59");
    const open = { ...applyPunch(empty, "clock_in", start), workDate: "2026-12-01" as const };
    expect(workDateOf(new Date(start.getTime() + 1000), open)).toBe("2026-12-01");
    expect(workDateOf(new Date(start.getTime() + 86_400_000), open)).toBe("2026-12-01");
    expect(workDateOf(new Date(start.getTime() + 86_400_001), open)).toBe("2026-12-02");
    expect(
      workDateOf(new Date(start.getTime() + 1000), { ...open, end: start.toISOString() }),
    ).toBe("2026-12-02");
  });

  it.each([
    [360, 0, false],
    [361, 44, true],
    [361, 45, false],
    [480, 45, false],
    [481, 59, true],
    [481, 60, false],
  ])("労働 %i 分、休憩 %i 分の不足判定", (work, rest, short) => {
    const start = at("09:00:00").getTime();
    const time = (minute: number) => new Date(start + minute * 60_000).toISOString();
    const day = {
      start: time(0),
      end: time(work + rest),
      breaks: rest ? [{ start: time(180), end: time(180 + rest) }] : [],
    };
    expect(dayProblems(day, { now })).toEqual(short ? ["insufficient_break"] : []);
  });

  it("未終了、重なり、未来、24時間超を検出する", () => {
    const start = at("09:00:00").toISOString();
    const rest = { start: at("12:00:00").toISOString(), end: at("13:00:00").toISOString() };
    expect(dayProblems({ start, end: null, breaks: [{ ...rest, end: null }] }, { now })).toEqual([
      "missing_clock_out",
      "missing_break_end",
    ]);
    expect(dayProblems({ start, end: now.toISOString(), breaks: [rest, rest] }, { now })).toContain(
      "overlap",
    );
    expect(dayProblems({ start, end: "2026-12-02T00:00:01Z", breaks: [rest] }, { now })).toEqual([
      "over_24_hours",
      "future",
    ]);
    expect(dayProblems(empty, { now })).toEqual([]);
  });

  it("締め月の境界、年越し、うるう年を扱う", () => {
    expect(workPeriod("2026-12", 20)).toEqual({ start: "2026-11-21", end: "2026-12-20" });
    expect(workPeriod("2026-12", 31)).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(workPeriod("2027-01", 1)).toEqual({ start: "2026-12-02", end: "2027-01-01" });
    expect(workPeriod("2028-02", 31).end).toBe("2028-02-29");
    expect(workPeriod("2027-02", 31).end).toBe("2027-02-28");
    expect(monthOfWorkDate("2026-12-20", 20)).toBe("2026-12");
    expect(monthOfWorkDate("2026-12-21", 20)).toBe("2027-01");
    expect(monthOfWorkDate("2028-02-29", 28)).toBe("2028-03");
    expect(() => workPeriod("2026-12", 29)).toThrow("締め日");
  });

  it.each([
    [
      2026,
      "0101 0112 0211 0223 0320 0429 0503 0504 0505 0506 0720 0811 0921 0922 0923 1012 1103 1123",
    ],
    [2027, "0101 0111 0211 0223 0321 0322 0429 0503 0504 0505 0719 0811 0920 0923 1011 1103 1123"],
    [2028, "0101 0110 0211 0223 0320 0429 0503 0504 0505 0717 0811 0918 0922 1009 1103 1123"],
  ] as const)("%i 年の国民の祝日・休日を全日照合する", (year, expected) => {
    const actual = [];
    for (
      let date = workPeriod(`${year}-01`, 31).start;
      date <= `${year}-12-31`;
      date = addDays(date, 1)
    ) {
      if (isPublicHoliday(date)) actual.push(date.slice(5).replace("-", ""));
    }
    expect(actual.join(" ")).toBe(expected);
  });

  it("曜日、法定休日、会社休日、祝日設定を反映する", () => {
    const terms = { weekdays: [1, 2, 3, 4, 5], legalHoliday: 5, publicHolidaysOff: true };
    expect(isScheduledDay("2026-09-22", terms, [])).toBe(false);
    expect(isScheduledDay("2026-09-22", { ...terms, publicHolidaysOff: false }, [])).toBe(true);
    expect(isScheduledDay("2026-09-24", terms, ["2026-09-24"])).toBe(false);
    expect(isScheduledDay("2026-09-24", terms, [])).toBe(true);
    expect(isScheduledDay("2026-09-25", terms, [])).toBe(false);
    expect(isScheduledDay("2026-09-26", terms, [])).toBe(false);
  });
});
