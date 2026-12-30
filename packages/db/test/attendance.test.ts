import { expect, it, vi } from "vitest";
import { ATTENDANCE_COLUMNS, suggestMapping } from "@niho-finance/payroll";
import { previewAttendance, saveAttendance } from "../src/attendance";
import type { Db } from "../src/audit";

const encode = (text: string) => new TextEncoder().encode(text);
const month = "2026-12";
const actor = "fixture@example.com";
const choices = {};
function fixture(attendanceMapping: unknown = null) {
  const upsert = vi.fn();
  const audit = vi.fn();
  const db = {
    employee: {
      findMany: vi
        .fn()
        .mockResolvedValue([{ id: "worker", name: "架空 花子", hiredOn: null, leftOn: null }]),
    },
    attendanceAlias: {
      findMany: vi.fn().mockResolvedValue([{ name: "A7", employeeId: "worker" }]),
      upsert,
    },
    payrollSettings: {
      findUnique: vi.fn().mockResolvedValue({
        weekdays: [1, 2, 3, 4, 5],
        attendanceMapping,
        averageWorkMinutes: 9600,
      }),
      upsert,
    },
    payrollRun: { findUnique: vi.fn().mockResolvedValue(null) },
    attendanceSummary: { upsert },
    auditLog: { create: audit },
    $queryRaw: vi.fn(),
  } as unknown as Db;
  return { db, upsert, audit };
}

it("新しい深夜列を聞き、使う列と使わない列を記憶する", async () => {
  const mapping = suggestMapping(["氏名", "労働日数", "深夜勤務時間"]);
  const bytes = encode(
    "月の集計\n氏名,労働日数,深夜勤務時間,深夜残業時間,休日残業\n架空花子,19.5,1:00,0:20,0\n合計,19.5,1:00,0:20,0\n,0,0,0,0",
  );
  const { db, upsert } = fixture(mapping);
  const first = await previewAttendance(db, month, bytes, { choices });
  expect(first).toMatchObject({ step: "mapping", open: { ambiguous: ["深夜残業時間"] } });
  await expect(saveAttendance(db, month, bytes, { choices }, { actor })).rejects.toThrow();
  expect(upsert).not.toHaveBeenCalled();
  mapping.ignored = ["深夜残業時間"];
  const next = await previewAttendance(fixture(mapping).db, month, bytes, {
    choices,
    scheduledDays: 20,
  });
  expect(next).toMatchObject({
    step: "review",
    skipped: 2,
    rows: [
      {
        employeeId: "worker",
        attendance: { attendedDays: 19.5, nightMinutes: 60, workedMinutes: null },
        errors: [],
      },
    ],
  });
  expect(next.rows[0]?.notices).toHaveLength(1);
});

it("不足する共通値・空の出勤日数・重複する従業員を拒否する", async () => {
  const { db, upsert, audit } = fixture();
  const bytes = encode("社員番号,出勤日数,法定外残業\nA7,20,61:00\n架空花子,,0:00");
  const result = await previewAttendance(db, month, bytes, { choices });
  expect(result.needs.scheduledDays).toBe(true);
  expect(result.rows[0]?.attendance.over60Minutes).toBe(60);
  expect(result.rows[1]?.errors).toContain("出勤日数が空です");
  expect(result.rows[0]?.errors[0]).toContain("同じ従業員");
  await expect(
    saveAttendance(db, month, bytes, { choices, scheduledDays: 20 }, { actor }),
  ).rejects.toThrow();
  expect(upsert).not.toHaveBeenCalled();
  expect(audit).not.toHaveBeenCalled();
});

it("ひな形で既定の対応を上書きせず、人数と変更の有無を監査する", async () => {
  const { db, upsert, audit } = fixture(suggestMapping(["氏名", "実働日数"]));
  const bytes = encode(ATTENDANCE_COLUMNS.join(",") + "\n架空 花子,20,19.5,0.5,0,1.5,0,0,0,160");
  await saveAttendance(db, month, bytes, { choices }, { actor });
  expect(upsert).toHaveBeenCalledTimes(1);
  expect(upsert.mock.calls[0]?.[0] as unknown).toMatchObject({ update: { overtimeMinutes: 90 } });
  expect(audit.mock.calls[0]?.[0] as unknown).toMatchObject({
    data: { after: { count: 1, mappingChanged: false } },
  });
});

it("見出しの差し替えは該当項目だけ再確認し、未知の列を指定できない", async () => {
  const mapping = suggestMapping(["氏名", "出勤日数", "実働時間", "法定外残業"]);
  const { db } = fixture(mapping);
  const bytes = encode("氏名,出勤日数,総勤務時間,法定外残業\n架空 花子,20,160:00,1:00");
  const result = await previewAttendance(db, month, bytes, { choices });
  expect(result.open.missing).toEqual(["workedMinutes"]);
  expect(result.mapping.fields.overtimeMinutes).toEqual(["法定外残業"]);
  await expect(previewAttendance(db, month, bytes, { choices, mapping })).rejects.toThrow();
});
