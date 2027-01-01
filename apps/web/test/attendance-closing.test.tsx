// @vitest-environment jsdom
import type * as Db from "@niho-finance/db";
import { act } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { groupReasons, ConfirmedPay } from "@/app/(app)/attendance/closing";
import AttendancePage from "@/app/(app)/attendance/page";

import { monthSelection, overtimeLabel, type ClosingRow } from "@/components/attendance/month";
import { OvertimeSummary } from "@/components/attendance/summary";
import { DayList } from "@/components/attendance/day-list";
import { CompanySettings } from "@/app/(app)/attendance/settings/company-settings";

const mocks = vi.hoisted(() => ({
  rows: [] as ClosingRow[],
  payroll: true,
  today: "2026-12-01",
  close: vi.fn(),
  reopen: vi.fn(),
  save: vi.fn(),
}));
vi.mock("@/lib/data", () => ({ loadCompanyFeatures: () => ({ payroll: mocks.payroll }) }));
vi.mock("@/lib/authz", () => ({
  requirePageRole: vi.fn(),
  payrollVisibility: () => ({ payrollDetail: false }),
}));
vi.mock("@/app/(app)/attendance/data", () => ({
  attendanceMonth: () => ({
    today: mocks.today,
    selection: monthSelection("2026-11", mocks.today as "2026-12-01", 31),
  }),
}));
vi.mock("@/app/(app)/payroll/_components/payroll-header", () => ({
  PayrollHeader: ({ actions }: { actions: React.ReactNode }) => actions,
}));
vi.mock("@/app/(app)/attendance/actions", () => ({
  closeAction: mocks.close,
  reopenAction: mocks.reopen,
  saveSettingsAction: mocks.save,
}));
vi.mock("@/app/me/attendance/actions", () => ({}));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@niho-finance/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  previewAttendanceClosing: () => ({ employees: mocks.rows, payMonth: "2026-12" }),
  loadOvertimeLimits: () => [],
}));

const candidate = {
  id: "one",
  name: "架空 一郎",
  version: "one-v",
  period: { start: "2026-11-01", end: "2026-11-30" },
  records: [],
  days: [],
  reasons: [],
  warnings: ["休憩が不足しています"],
  imported: false,
  confirmed: false,
  closed: false,
  canReopen: false,
  payMonth: "2026-12",
  summary: {
    attendedDays: 1,
    absentDays: 0,
    paidLeaveDays: 0,
    workedMinutes: 480,
    withinMinutes: 0,
    overtimeMinutes: 0,
    holidayMinutes: 0,
    nightMinutes: 0,
    latenessMinutes: 0,
  },
} as unknown as ClosingRow;
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const button = (label: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (label: string) => act(() => userEvent.click(button(label)!));
async function list(...rows: ClosingRow[]) {
  mocks.rows = rows;
  const page = await AttendancePage({ searchParams: Promise.resolve({ month: "2026-11" }) });
  act(() => root.render(page));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  mocks.today = "2026-12-01";
  for (const mock of [mocks.close, mocks.reopen, mocks.save])
    mock.mockResolvedValue({ ok: true, data: "保存しました" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

it("給与が切のときは締め月と確認に支給の案内を出さない", async () => {
  mocks.payroll = false;
  try {
    await list({ ...candidate, confirmed: true });
    expect(host.textContent).not.toContain("支給");
    await click("勤怠を締める");
    expect(host.textContent).not.toContain("支給");
  } finally {
    mocks.payroll = true;
  }
});

it("同日の重複を数えず、最初の日と休暇の承認へ結ぶ", async () => {
  const reasons = [
    "2026-11-08 勤務の記録がありません",
    "2026-11-01 勤務の記録がありません",
    "2026-11-01 勤務の記録がありません",
    "承認待ちの休暇申請があります",
    "2026-11-07 承認待ちの修正があります",
  ];
  expect(groupReasons(reasons)[0]).toEqual({ date: "2026-11-01", text: "未記録 2 日" });
  await list({ ...candidate, reasons });
  await click("勤怠を締める");
  expect(host.querySelector('a[href$="#day-2026-11-01"]')?.textContent).toBe("未記録 2 日");
  expect(host.querySelector('a[href$="#day-2026-11-07"]')?.textContent).toContain("承認待ちの修正");
  expect(host.querySelector('a[href="/leave/requests"]')).toBeTruthy();
});

it("確定済みの締めから給与権限がある場合だけ翌月へ進む", async () => {
  await list({ ...candidate, closed: true, confirmed: true, applied: true });
  expect(host.textContent).toContain("差額は次回の支給で訂正します");
  expect(host.textContent).not.toContain("次回の支給を開く");
  act(() => root.render(<ConfirmedPay row={candidate} canOpen />));
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/payroll/runs/new?month=2027-01");
});

it("対象なし・期間内・一部締め・全員締めを区別する", async () => {
  await list();
  expect(host.textContent).toContain("記録対象の従業員がいません");
  expect(button("勤怠を締める")).toBeUndefined();
  mocks.today = "2026-11-30";
  await list(candidate);
  expect(button("勤怠を締める")?.disabled).toBe(true);
  expect(host.textContent).toContain("12月1日から");
  mocks.today = "2026-12-01";
  const closed = { ...candidate, closed: true, canReopen: true };
  await list(closed, { ...candidate, id: "two" });
  expect(button("勤怠を締める")?.disabled).toBe(false);
  expect(host.textContent).toContain("12 月の支給に反映");
  await list(closed);
  expect(button("勤怠を締める")).toBeUndefined();
  await click("締めを解除");
  const reason = host.querySelector("textarea")!;
  expect(reason.required).toBe(true);
  await act(() => userEvent.type(reason, "再集計"));
  await click("締めを解除する");
  expect(mocks.reopen).toHaveBeenCalledWith("2026-11", "one", "再集計");
  await list({ ...closed, confirmed: true, canReopen: false });
  expect(button("締めを解除")).toBeUndefined();
});

it("確認で理由のある人を除き、同意した取込だけを置き換える", async () => {
  await list(
    candidate,
    { ...candidate, id: "two", reasons: ["2026-11-02 勤務の記録がありません"] },
    { ...candidate, id: "three", imported: true },
    { ...candidate, id: "four", imported: true },
  );
  await click("勤怠を締める");
  expect(host.textContent).toContain("休憩が不足しています");
  expect(host.querySelector("a[href$='#day-2026-11-02']")?.textContent).toContain(
    "勤務の記録がありません",
  );
  expect(button("1 人の勤怠を締める")).toBeDefined();
  await act(() => userEvent.click(host.querySelectorAll("input")[1]!));
  await click("2 人の勤怠を締める");
  expect(mocks.close).toHaveBeenCalledWith("2026-11", [
    { id: "one", version: "one-v", replace: false },
    { id: "three", version: "one-v", replace: true },
  ]);
  await list({ ...candidate, confirmed: true, imported: true });
  await click("勤怠を締める");
  expect(host.textContent).toContain("確定した支給には反映しません");
  await click("1 人の勤怠を締める");
  expect(mocks.close).toHaveBeenLastCalledWith("2026-11", [
    { id: "one", version: "one-v", replace: false },
  ]);
});

it("本人の締め済みの勤務には修正を出さない", () => {
  const day = {
    workDate: "2026-11-02",
    day: { start: null, end: null, breaks: [], leave: "paid_leave" },
    scheduled: true,
    employed: true,
    type: "workday",
    revision: 1,
    minutes: null,
    attendanceCredit: null,
    override: "workday",
    source: "entry",
    integrationName: undefined,
    editable: false,
    corrections: [],
    problems: [],
  } as ClosingRow["records"][number];
  act(() =>
    root.render(<DayList days={[day]} details={[]} terms={candidate.terms} today="2026-12-01" />),
  );
  expect(host.textContent).toContain("有給休暇");
  expect(host.textContent).toContain("振替・労働日");
  expect(host.querySelector("button")).toBeNull();
});

it("月の詳細は該当期間をすべて示し、平均の端数を切り上げる", () => {
  act(() =>
    root.render(
      <OvertimeSummary
        row={{
          employeeId: "one",
          name: "架空 一郎",
          overtimeMinutes: 2701,
          combinedMinutes: 4801,
          averageMinutes: 4800.5,
          yearlyMinutes: 21601,
          monthsOver45: 1,
          limits: [
            { kind: "monthly", state: "over", limit: 2700, minutes: 2701 },
            { kind: "yearly", state: "over", limit: 21600, minutes: 21601 },
            { kind: "average", state: "over", limit: 4800, minutes: 4800.5, months: 2 },
          ],
        }}
      />,
    ),
  );
  expect(host.textContent).toContain("今月の時間外 45時間1分");
  expect(host.textContent).toContain("年の累計 360時間1分");
  expect(host.textContent).toContain("直近2か月の平均 80時間1分");
});

it("残業の超過を接近より優先する", () => {
  expect(
    overtimeLabel([
      { kind: "monthly", state: "near", limit: 2700, minutes: 2400 },
      { kind: "yearly", state: "over", limit: 21600, minutes: 21601 },
    ]),
  ).toBe("年 360時間を超過");
});

it("設定は自動の支給月と上限を保存し、範囲外は送信しない", async () => {
  const settings = {
    wageClosingDay: 31,
    workStartMinutes: 540,
    workEndMinutes: 1080,
    breakMinutes: 60,
    weekdays: [1, 2, 3, 4, 5],
    legalHoliday: 0,
    weekStart: 1,
    publicHolidaysOff: true,
    weeklyLimitMinutes: 2640 as const,
    attendancePayMonthOffset: null,
    overtimeStartMonth: 4,
    overtimeSpecialClause: false,
    overtimeMonthlyLimitMinutes: 2700,
    overtimeYearlyLimitMinutes: 21600,
  };
  act(() => root.render(<CompanySettings settings={settings} holidays={[]} offset={1} />));
  expect(host.textContent).toContain("自動（翌月）");
  const monthly = host.querySelector<HTMLInputElement>("[name=monthlyLimit]")!;
  monthly.value = "45.5";
  await click("保存する");
  expect(mocks.save).not.toHaveBeenCalled();
  monthly.value = "45";
  await click("保存する");
  expect(mocks.save).toHaveBeenCalledWith(settings, []);
  const odd = { ...settings, overtimeSpecialClause: true, overtimeMonthlyLimitMinutes: 5999 };
  act(() => root.render(<CompanySettings key="odd" settings={odd} holidays={[]} offset={1} />));
  const limit = host.querySelector<HTMLInputElement>("[name=monthlyLimit]")!;
  await click("保存する");
  expect(mocks.save).toHaveBeenLastCalledWith(odd, []);
  limit.value = "45.5";
  await click("保存する");
  expect(mocks.save).toHaveBeenLastCalledWith({ ...odd, overtimeMonthlyLimitMinutes: 2730 }, []);
});
