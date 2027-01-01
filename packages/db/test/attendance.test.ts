import { expect, it, vi } from "vitest";
import { ATTENDANCE_COLUMNS, suggestMapping } from "@niho-finance/payroll";
import { previewAttendance, saveAttendance } from "../src/attendance";
import type { Db } from "../src/audit";

const encode = (text: string) => new TextEncoder().encode(text);
const month = "2026-12";
const actor = "fixture@example.com";
const choices = {};
function fixture(
  attendanceMapping: unknown = null,
  averageWorkMinutes = 9600,
  payType = "monthly",
  unitPay = 1200n,
  leftOn: Date | null = null,
) {
  const upsert = vi.fn();
  const audit = vi.fn();
  const db = {
    employee: {
      findMany: vi.fn().mockResolvedValue([
        {
          id: "worker",
          commuteKm: { toNumber: () => 0 },
          name: "架空 花子",
          payrollReady: true,
          birthDate: new Date("1990-04-01"),
          insuredFrom: null,
          hiredOn: null,
          leftOn,
          payType,
          unitPay,
        },
      ]),
    },
    company: { findFirst: vi.fn().mockResolvedValue(null) },
    attendanceAlias: {
      findMany: vi.fn().mockResolvedValue([{ name: "A7", employeeId: "worker" }]),
      upsert,
    },
    payrollSettings: {
      findUnique: vi.fn().mockResolvedValue({
        weekdays: [1, 2, 3, 4, 5],
        attendanceMapping,
        averageWorkMinutes,
      }),
      upsert,
    },
    payrollRun: { findUnique: vi.fn().mockResolvedValue(null) },
    attendanceSummary: { upsert, findFirst: vi.fn().mockResolvedValue(null) },
    auditLog: { create: audit },
    $queryRaw: vi.fn(),
  } as unknown as Db;
  return { db, upsert, audit };
}

it("有休列がないときに登録日数を選び、CSV の有休列を優先する", async () => {
  const findMany = vi.fn().mockResolvedValue([{ employeeId: "worker", leave: "half_paid_leave" }]);
  const setup = (payType: string) => ({
    ...fixture(null, 9600, payType).db,
    company: {
      findFirst: vi.fn().mockResolvedValue({ paidLeaveEnabled: true, attendanceEnabled: false }),
    },
    payrollSettings: {
      findUnique: vi.fn().mockResolvedValue({
        weekdays: [1, 2, 3, 4, 5],
        wageClosingDay: 31,
        attendancePayMonthOffset: 0,
        averageWorkMinutes: 9600,
        weeklyLimitMinutes: 2400,
        workStartMinutes: 540,
        workEndMinutes: 1050,
        breakMinutes: 60,
      }),
    },
    attendanceDay: {
      findMany,
    },
  });
  const db = setup("monthly") as unknown as Db;
  const options = { choices, scheduledDays: 20 };
  const csv = encode("氏名,出勤日数,法定外残業\n架空花子,19,0");
  const first = await previewAttendance(db, month, csv, options);
  expect(first.rows[0]).toMatchObject({ registeredLeave: 0.5, attendance: { paidLeaveDays: 0 } });
  const selected = await previewAttendance(db, month, csv, { ...options, usePaidLeave: true });
  expect(selected.rows[0]?.attendance.paidLeaveDays).toBe(0.5);
  expect(selected.version).not.toBe(first.version);
  const mapped = await previewAttendance(
    db,
    month,
    encode("氏名,出勤日数,法定外残業,有休日数\n架空花子,19,0,1"),
    { ...options, usePaidLeave: true },
  );
  expect(mapped.rows[0]?.attendance.paidLeaveDays).toBe(1);
  findMany.mockResolvedValueOnce([
    { employeeId: "worker", leave: null, leaveMinutes: 120, employee: { workTerms: null } },
    { employeeId: "worker", leave: "special_leave", specialLeavePaid: true },
  ]);
  const hours = await previewAttendance(db, month, csv, { ...options, usePaidLeave: true });
  expect(hours.rows[0]?.attendance).toMatchObject({ paidLeaveDays: 1, paidLeaveMinutes: 120 });
  // 所定 7:30: the whole day taken as 8 hours is paid as 7:30 and does not come off the days worked.
  findMany.mockResolvedValueOnce(
    [480, 120].map((leaveMinutes) => ({
      employeeId: "worker",
      leave: null,
      leaveMinutes,
      employee: { workTerms: null },
    })),
  );
  const daily = await previewAttendance(setup("daily") as unknown as Db, month, csv, {
    ...options,
    usePaidLeave: true,
  });
  expect(daily.rows[0]?.attendance).toMatchObject({
    paidLeaveMinutes: 570,
    workedLeaveMinutes: 120,
  });
  expect(daily.rows[0]?.notices.join()).toContain("二重に引く");
});

it("新しい深夜列を聞き、使う列と使わない列を記憶する", async () => {
  const mapping = suggestMapping(["氏名", "労働日数", "深夜勤務時間"]);
  const bytes = encode(
    "月の集計\n氏名,労働日数,深夜勤務時間,深夜残業時間,休日残業\n架空花子,19.5,1:00,0:20,0\n合計（1 名）,19.5,1:00,0:20,0\n,0,0:00,-,0",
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
  const { version } = await previewAttendance(db, month, bytes, { choices });
  await expect(saveAttendance(db, month, bytes, { choices }, { actor })).rejects.toThrow(
    "もう一度確認",
  );
  await saveAttendance(db, month, bytes, { choices, confirmed: version }, { actor });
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

it("名前が空でも実績がある行は、読み飛ばさずに誤りにする", async () => {
  const { db, upsert } = fixture();
  const bytes = encode(
    "氏名,出勤日数,法定外残業,部署\n架空 花子,20,1:00,営業\n,19,3:00,営業\n,39,4:00,合計",
  );
  const input = { choices, scheduledDays: 20 };
  const result = await previewAttendance(db, month, bytes, input);
  expect(result.skipped).toBe(1);
  expect(result.rows.map(({ errors }) => errors)).toEqual([[], ["従業員の名前が空です"]]);
  await expect(
    saveAttendance(db, month, bytes, { ...input, confirmed: result.version }, { actor }),
  ).rejects.toThrow("行の誤り");
  expect(upsert).not.toHaveBeenCalled();
});

it("保存した対応に無い残業の列が増えたら、0 分にせず使い方を聞く", async () => {
  const mapping = suggestMapping(["氏名", "出勤日数", "法定外残業"]);
  const bytes = encode("氏名,出勤日数,法定外残業,法定内残業\n架空 花子,20,1:00,2:00");
  const result = await previewAttendance(fixture(mapping).db, month, bytes, { choices });
  expect(result).toMatchObject({ step: "mapping", open: { ambiguous: ["法定内残業"] } });
  const template = encode(
    ATTENDANCE_COLUMNS.join(",") + ",有休日数\n架空 花子,20,19,0,0,0,0,0,0,160,1",
  );
  const added = await previewAttendance(fixture(mapping).db, month, template, { choices });
  expect(added).toMatchObject({
    step: "mapping",
    template: false,
    open: { ambiguous: ["有休日数"], missing: [], timeFormat: false },
  });
});

it("足し合わせた列の片方が無くなったら、残りの列を保って確かめる", async () => {
  const mapping = suggestMapping(["氏名", "出勤日数", "遅刻時間", "早退時間"]);
  const bytes = encode("氏名,出勤日数,遅刻時間,早退分\n架空 花子,20,0:30,0:15");
  const { db } = fixture(mapping);
  const result = await previewAttendance(db, month, bytes, { choices });
  expect(result.step).toBe("mapping");
  expect(result.mapping.fields.latenessMinutes).toEqual(["遅刻時間", "早退時間"]);
  const next = await previewAttendance(db, month, bytes, {
    choices,
    scheduledDays: 20,
    mapping: {
      ...result.mapping,
      fields: { ...result.mapping.fields, latenessMinutes: ["遅刻時間", "早退分"] },
    },
  });
  expect(next.rows[0]?.attendance.latenessMinutes).toBe(45);
});

it("確認した後に給与の設定が変わったら保存しない", async () => {
  const { db } = fixture();
  const bytes = encode("氏名,出勤日数,法定外残業,総労働時間\n架空 花子,20,2:00,");
  const input = { choices, scheduledDays: 20 };
  const { version, rows } = await previewAttendance(db, month, bytes, input);
  expect(rows[0]?.attendance).toMatchObject({ averageWorkMinutes: 9600, workedMinutes: null });
  const changed = fixture(null, 10_800);
  await expect(
    saveAttendance(changed.db, month, bytes, { ...input, confirmed: version }, { actor }),
  ).rejects.toThrow("もう一度確認");
  expect(changed.upsert).not.toHaveBeenCalled();
});

it("時給と日給で所定日数の空欄を補い、対象の変更を再確認する", async () => {
  const bytes = encode(
    "氏名,出勤日数,欠勤日数,有休日数,総労働時間,法定外残業,法定休日労働時間\n架空 花子,19.5,0.5,1,160:30,6:00,2:00",
  );
  const hourly = await previewAttendance(fixture(null, 9600, "hourly").db, month, bytes, {
    choices,
  });
  expect(hourly.needs.scheduledDays).toBe(false);
  expect(hourly.rows[0]).toMatchObject({
    target: { targetMinutes: 9150 },
    attendance: { scheduledDays: 21 },
    notices: [],
    errors: [],
  });
  const daily = fixture(null, 9600, "daily");
  expect((await previewAttendance(daily.db, month, bytes, { choices })).rows[0]).toMatchObject({
    target: { targetDays: 19.5 },
    notices: [expect.stringContaining("有休・法定休日の日が入っていないか")],
    errors: [],
  });
  const counted = await previewAttendance(
    fixture(null, 9600, "daily").db,
    month,
    encode("氏名,出勤日数,有休日数,所定労働日数\n架空 花子,20,1,20"),
    { choices },
  );
  expect(counted.rows[0]?.notices).toEqual([
    expect.stringContaining("所定労働日数より 1 日多く"),
    expect.stringContaining("有休の日が入っていないか"),
  ]);
  const blank = await previewAttendance(
    fixture(null, 9600, "daily").db,
    month,
    encode("氏名,出勤日数,有休日数\n架空 花子,20,1"),
    { choices },
  );
  expect(blank.rows[0]?.notices).toEqual([expect.stringContaining("有休の日が入っていないか")]);
  const hours = await previewAttendance(
    fixture(null, 9600, "daily").db,
    month,
    encode("氏名,出勤日数,有休時間\n架空 花子,20,2:00"),
    { choices },
  );
  expect(hours.rows[0]?.notices).toEqual([expect.stringContaining("休んだ時間が遅刻早退に")]);
  const raised = fixture(null, 9600, "hourly", 1500n);
  await expect(
    saveAttendance(raised.db, month, bytes, { choices, confirmed: hourly.version }, { actor }),
  ).rejects.toThrow("もう一度確認");
  await expect(
    saveAttendance(daily.db, month, bytes, { choices, confirmed: hourly.version }, { actor }),
  ).rejects.toThrow("もう一度確認");
  const missing = await previewAttendance(
    fixture(null, 9600, "hourly").db,
    month,
    encode("氏名,出勤日数\n架空 花子,1"),
    { choices },
  );
  expect(missing.rows[0]?.errors).toContain("時給の計算に、総労働時間の列が要ります");
});

it("退職の翌々月までCSVで取り込み、所定内の時間外は0分とする", async () => {
  const bytes = encode("氏名,出勤日数,法定外残業\n架空 花子,20,2:00");
  const preview = (date: string) =>
    previewAttendance(fixture(null, 9600, "monthly", 1200n, new Date(date)).db, month, bytes, {
      choices,
      scheduledDays: 20,
    });
  expect((await preview("2026-10-01")).rows[0]).toMatchObject({
    employeeId: "worker",
    attendance: { overtimeMinutes: 120, scheduledOvertimeMinutes: 0 },
  });
  expect((await preview("2026-09-30")).rows[0]?.employeeId).toBeNull();
});
