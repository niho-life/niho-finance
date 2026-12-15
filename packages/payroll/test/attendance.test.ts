import { describe, expect, it } from "vitest";
import { attendanceMinutes, calculateAttendance } from "../src";

describe("勤怠から割増と控除を算出", () => {
  it("normalizes hours and minutes without floating point rounding", () => {
    expect(["6時間", "6h", "６：３０", "6.5"].map(attendanceMinutes)).toEqual([360, 360, 390, 390]);
    expect(["6:60", "6.51", "-3h", "時間"].map(attendanceMinutes)).toEqual([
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
