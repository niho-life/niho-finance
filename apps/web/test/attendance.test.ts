import { describe, it, expect } from "vitest";
import { applyPunch, nextPunches, punchState, type Workday } from "@niho-finance/payroll";
import { clockLabel, timeLabel, workdayFromForm } from "@/components/attendance/time";
import { monthSelection } from "@/components/attendance/month";

const workDate = "2027-01-06";
const empty: Workday = { start: null, end: null, breaks: [] };

describe("勤怠", () => {
  it("勤務の状態と次の操作を日本時間で示す", () => {
    const label = (day: Workday, previousOpen = false) =>
      clockLabel({ workDate, day, previousOpen, state: punchState(day) });
    expect(label(empty)).toBe("未出勤");
    const working = applyPunch(empty, "clock_in", new Date("2027-01-06T00:02:00Z"));
    expect(label(working)).toBe("9:02 から勤務中");
    expect(nextPunches(punchState(working))).toEqual(["break_start", "clock_out"]);
    const rest = applyPunch(working, "break_start", new Date("2027-01-06T03:01:00Z"));
    expect(label(rest)).toBe("12:01 から休憩中");
    expect(nextPunches(punchState(rest))).toEqual(["break_end"]);
    expect(label({ ...working, end: "2027-01-06T09:05:00Z" })).toBe("9:02 – 18:05");
    expect(label({ ...working, start: "2027-01-06T13:00:00Z" }, true)).toBe(
      "1月6日 22:00 から勤務中",
    );
  });

  it("翌日の退勤と複数の休憩を日本時間から変換する", () => {
    const form = new FormData();
    form.set("start", "22:00");
    form.set("end", "02:00");
    form.append("breakStart", "23:45");
    form.append("breakEnd", "00:15");
    form.append("breakStart", "01:00");
    form.append("breakEnd", "01:10");
    const day = workdayFromForm(workDate, form);
    expect(day).toEqual({
      start: "2027-01-06T13:00:00.000Z",
      end: "2027-01-06T17:00:00.000Z",
      breaks: [
        { start: "2027-01-06T14:45:00.000Z", end: "2027-01-06T15:15:00.000Z" },
        { start: "2027-01-06T16:00:00.000Z", end: "2027-01-06T16:10:00.000Z" },
      ],
    });
    expect(timeLabel(day.end, workDate)).toBe("翌 2:00");
    form.set("noWork", "on");
    expect(workdayFromForm(workDate, form)).toEqual(empty);
  });
  it("休暇・欠勤の区分と半日休暇を保持する", () => {
    const form = new FormData();
    form.set("noWork", "on");
    form.set("leave", "paid_leave");
    expect(workdayFromForm(workDate, form)).toEqual({ ...empty, leave: "paid_leave" });
    form.delete("noWork");
    form.set("start", "09:00");
    form.set("end", "12:00");
    expect(() => workdayFromForm(workDate, form)).toThrow();
    form.set("leave", "half_paid_leave");
    expect(workdayFromForm(workDate, form).leave).toBe("half_paid_leave");
  });

  it("出勤と同じ時刻の退勤は翌日にする", () => {
    const form = new FormData();
    form.set("start", "09:00");
    form.set("end", "09:00");
    expect(workdayFromForm(workDate, form)).toEqual({
      start: new Date(`${workDate}T09:00:00+09:00`).toISOString(),
      end: new Date(Date.parse(`${workDate}T09:00:00+09:00`) + 86_400_000).toISOString(),
      breaks: [],
    });
  });

  it("欠けた時刻や不正な入力は受け付けない", () => {
    const form = new FormData();
    form.set("start", "09:00");
    expect(() => workdayFromForm(workDate, form)).toThrow("時刻");
    form.set("end", "24:00");
    expect(() => workdayFromForm(workDate, form)).toThrow("時刻");
    form.set("end", "18:00");
    expect(workdayFromForm(workDate, form).start).toBe("2027-01-06T00:00:00.000Z");
    form.set("breakStart", "12:00");
    expect(() => workdayFromForm(workDate, form)).toThrow("休憩");
  });

  it("勤務中の修正は退勤と最後の休憩の終わりを空にできる", () => {
    const form = new FormData();
    form.set("start", "09:00");
    form.set("end", "");
    form.append("breakStart", "10:00");
    form.append("breakEnd", "10:15");
    form.append("breakStart", "12:00");
    form.append("breakEnd", "");
    expect(() => workdayFromForm(workDate, form)).toThrow("時刻");
    const day = workdayFromForm(workDate, form, true);
    expect(day).toEqual({
      start: "2027-01-06T00:00:00.000Z",
      end: null,
      breaks: [
        { start: "2027-01-06T01:00:00.000Z", end: "2027-01-06T01:15:00.000Z" },
        { start: "2027-01-06T03:00:00.000Z", end: null },
      ],
    });
    expect(nextPunches(punchState(day))).toEqual(["break_end"]);
    form.set("end", "18:00");
    expect(() => workdayFromForm(workDate, form, true)).toThrow("時刻");
  });

  it("締め月で未来の月を制限する", () => {
    expect(monthSelection("2027-02", "2027-01-20", 20).month).toBe("2027-01");
    expect(monthSelection(undefined, "2027-01-21", 20).month).toBe("2027-02");
  });
});
