// @vitest-environment jsdom
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, it, expect, vi } from "vitest";
import { leaveBalance } from "@niho-finance/payroll";
import { LeaveForm } from "@/app/me/leave/form";
import { balanceMetrics } from "@/app/(app)/leave/summary";
import { EmployeeSettings } from "@/app/(app)/attendance/settings/employee-settings";
import LeavePage from "@/app/(app)/leave/page";
import LeaveDetail from "@/app/(app)/leave/[employeeId]/page";
import type { LeaveData, Person } from "@/app/(app)/leave/data";
import { PayrollHeader } from "@/app/(app)/payroll/_components/payroll-header";

const mocks = vi.hoisted(() => ({
  data: vi.fn(),
  features: vi.fn(),
  visibility: vi.fn(),
  save: vi.fn(),
  preview: vi.fn(),
}));
vi.mock("@/app/(app)/leave/data", () => ({ leaveData: mocks.data }));
vi.mock("@/app/me/leave/actions", () => ({ previewLeave: mocks.preview, submitLeave: mocks.save }));
vi.mock("@/app/(app)/leave/actions", () => ({
  saveLeave: mocks.save,
  previewCompanyLeave: mocks.preview,
  registerCompanyLeave: vi.fn(),
}));
vi.mock("@/app/(app)/attendance/actions", () => ({ saveTermsAction: vi.fn() }));
vi.mock("@/lib/authz", () => ({ payrollVisibility: mocks.visibility }));
vi.mock("@/lib/data", () => ({ loadCompanyFeatures: mocks.features }));
vi.mock("@/components/ui/toast", () => ({ useToast: () => vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const today = "2026-12-31";
const settings = {
  weekdays: [1, 2, 3, 4, 5],
  workStartMinutes: 540,
  workEndMinutes: 1080,
  breakMinutes: 60,
  legalHoliday: 0,
  weekStart: 0,
  wageClosingDay: 31,
  publicHolidaysOff: true,
  weeklyLimitMinutes: 2400,
  attendancePayMonthOffset: null,
  overtimeStartMonth: 4,
  overtimeSpecialClause: false,
  overtimeMonthlyLimitMinutes: 2700,
  overtimeYearlyLimitMinutes: 21600,
} as const;
const work = { ...settings, weekdays: [...settings.weekdays] };
const person: Person = {
  id: "one",
  name: "架空 一郎",
  active: true,
  missingHire: false,
  urgent: false,
  periods: [],
  approved: [],
  holidays: [],
  otherLeaves: [],
  pending: [],
  available: 0,
  availableMinutes: 0,
  plannedMinutes: 0,
  requestedMinutes: 0,
  planned: 0,
  requested: 0,
  next: null,
  limit: "2027-12-31",
  individual: false,
  recordsAttendance: true,
  terms: { ...work, startMinutes: 540, endMinutes: 1080, overtimeExempt: false },
  due: true,
  proposal: {
    baseOn: "2026-10-01",
    from: "2026-04-01",
    days: 10,
    granted: 0,
    round: 1,
    weekdays: 5,
    weeklyMinutes: 2400,
  },
  attendance: { rate: 65, complete: true, total: 100, present: 65 },
  ...leaveBalance<Person["grants"][number]>([], [], today),
};
const other: Person = {
  ...person,
  id: "two",
  name: "架空 二郎",
  attendance: { rate: 65, complete: false, total: 100, present: 65 },
  proposal: { ...person.proposal!, weekdays: 4, weeklyMinutes: 1440, days: 7 },
};
const existing: Person = {
  ...person,
  id: "three",
  name: "架空 三郎",
  due: false,
  proposal: null,
  ...leaveBalance(
    [
      {
        id: "grant",
        dayMinutes: null,
        baseOn: "2026-01-01",
        expiresOn: "2027-12-31",
        source: "manual" as const,
        days: 0.5,
        statutoryDays: 0.5,
        openingUsed: 0,
        memo: null,
        advance: false,
      },
    ],
    [],
    today,
  ),
};
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);
const click = (element: HTMLElement) => act(() => userEvent.click(element));
async function render(page: ReactElement) {
  const {
    children: [header, ...contents],
  } = page.props as {
    children: [ReactElement<Parameters<typeof PayrollHeader>[0]>, ...ReactNode[]];
  };
  const result = await PayrollHeader(header.props);
  act(() =>
    root.render(
      <>
        {result}
        {contents}
      </>,
    ),
  );
}

async function list(rows: Person[], grant?: string) {
  const data: LeaveData = {
    rows,
    today,
    monthDay: null,
    waiting: rows.filter((r) => r.due).length,
    urgent: 0,
    pending: 0,
    settings: work,
    attendanceEnabled: false,
    hourlyLeaveEnabled: false,
    specialTypes: [],
  };
  mocks.data.mockReturnValue(data);
  const page = await LeavePage({ searchParams: Promise.resolve({ grant }) });
  await render(page);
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
  mocks.features.mockReturnValue({ paidLeave: true, attendance: true, payroll: true });
  mocks.visibility.mockReturnValue({ payrollDetail: true });
  mocks.save.mockResolvedValue({ ok: true, data: "保存しました" });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("導入時は残日数が主操作、付与済みの人がいれば未登録の在籍者だけを選ぶ", async () => {
  await list([person, other]);
  expect(button("残日数を登録")?.className).toContain("bg-primary");
  await list([person, existing, { ...other, active: false, due: false }]);
  expect(button("1 人に付与する")?.className).toContain("bg-primary");
  await click(button("残日数を登録")!);
  expect(host.querySelector("dialog[open]")?.textContent).toContain(person.name);
  expect(host.querySelector("dialog[open]")?.textContent).not.toContain(existing.name);
  expect(host.querySelector("dialog[open]")?.textContent).not.toContain(other.name);
});

it("残日数の保存に失敗したら同じエラーの再送信でも理由へ移る", async () => {
  await list([person, other]);
  await click(button("残日数を登録")!);
  const dialog = host.querySelector("dialog[open]")!;
  const submit = dialog.querySelector<HTMLButtonElement>("footer button")!;
  mocks.save.mockResolvedValue({
    ok: false,
    error: "架空 花子（入社日 2026/04/01）: 基準日を確認してください",
  });
  for (let i = 0; i < 2; i++) {
    await click(submit);
    expect(document.activeElement).toBe(dialog.querySelector('[role="alert"]'));
    expect(document.activeElement?.textContent).toContain("基準日を確認してください");
  }
});

it("要対応から開き、確定した出勤率だけで付与なしを選び、人数を更新する", async () => {
  await list([person, other], "1");
  const dialog = host.querySelector("dialog[open]")!;
  expect(dialog.textContent).toContain("出勤率 65%（8 割未満）");
  expect(dialog.textContent).toContain("出勤率 記録なし");
  expect(dialog.querySelector<HTMLInputElement>("[name=onedays]")?.value).toBe("0");
  expect(dialog.querySelector<HTMLInputElement>("[name=twodays]")?.value).toBe("7");
  const submit = dialog.querySelector<HTMLButtonElement>("footer button")!;
  await click(dialog.querySelector<HTMLElement>("[name=twoinclude]")!);
  expect(submit.textContent).toBe("1 人に付与する");
  await click(dialog.querySelector<HTMLElement>("[name=oneinclude]")!);
  expect(submit.disabled).toBe(true);
  await click(dialog.querySelector<HTMLElement>("[name=oneinclude]")!);
  await click(submit);
  expect((mocks.save.mock.calls[0]?.[1] as FormData).get("onedays")).toBe("0");
});

it("期間の確認が終わるまで申請を止め、労働日と不足を表示する", async () => {
  mocks.preview.mockResolvedValue({
    ok: true,
    data: { calendarDays: 3, dates: ["2026-12-31", "2027-01-02"], error: "有給休暇が不足します" },
  });
  act(() => root.render(<LeaveForm limit="2027-12-31" />));
  await click(button("休暇を申請する")!);
  expect(button("申請する")?.disabled).toBe(true);
  const start = host.querySelector<HTMLInputElement>("input[name=startsOn]")!;
  await act(() => userEvent.type(start, today));
  const end = host.querySelector<HTMLInputElement>("input[name=endsOn]")!;
  expect(end.value).toBe(today);
  await act(() => userEvent.clear(end));
  await act(() => userEvent.type(end, "2027-01-02"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(host.textContent).toContain("3 日間（労働日 2 日）");
  expect(host.textContent).toContain("有給休暇が不足します");
  expect(button("申請する")?.disabled).toBe(true);
  mocks.preview.mockResolvedValue({
    ok: true,
    data: { calendarDays: 3, dates: ["2026-12-31", "2027-01-02"], error: null },
  });
  await act(() => userEvent.selectOptions(host.querySelector("select[name=unit]")!, "half"));
  expect(button("申請する")?.disabled).toBe(true);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  await click(button("申請する")!);
  expect((mocks.save.mock.calls[0]?.[0] as FormData).get("unit")).toBe("half");
});

it("詳細で前借りを表示し、半日に変えたら通常の登録に戻す", async () => {
  mocks.data.mockReturnValue({ rows: [existing], today, attendanceEnabled: false });
  const page = await LeaveDetail({ params: Promise.resolve({ employeeId: existing.id }) });
  await render(page);
  expect(button("残日数を登録")).toBeUndefined();
  await click(button("休暇を登録")!);
  expect(host.textContent).toContain("0.5 日の前借りになります");
  expect(button("前借りで登録する")).toBeDefined();
  await act(() => userEvent.selectOptions(host.querySelector("select[name=unit]")!, "half"));
  await click(button("登録する")!);
  const [kind, form] = mocks.save.mock.calls[0] as [string, FormData];
  expect(kind).toBe("use");
  expect([form.get("date"), form.get("leave"), form.get("advance")]).toEqual([today, "half", null]);
});

it("権限と機能に応じて勤怠、休暇、給与の順に並べる", async () => {
  await list([person]);
  expect([...host.querySelectorAll("nav a")].map((a) => a.textContent)).toEqual([
    "勤怠",
    "休暇",
    "従業員",
    "毎月",
    "年次",
    "設定",
  ]);
  mocks.visibility.mockReturnValue({ payrollDetail: false });
  await list([person]);
  expect([...host.querySelectorAll("nav a")].map((a) => a.textContent)).toEqual(["勤怠", "休暇"]);
  mocks.features.mockReturnValue({ paidLeave: true, attendance: true, payroll: false });
  await list([person]);
  expect([...host.querySelectorAll("nav a")].map((a) => a.textContent)).toEqual([
    "勤怠",
    "休暇",
    "従業員",
  ]);
  expect(host.querySelector("nav a:last-child")?.getAttribute("href")).toBe("/employees");
  mocks.features.mockReturnValue({ paidLeave: true, attendance: false, payroll: true });
  await list([person]);
  expect(host.querySelector("nav")).toBeNull();
});

it("個人の所定労働は勤怠の設定項目を休暇の画面だけで隠す", async () => {
  const fields = {
    employeeId: person.id,
    terms: person.terms,
    individual: person.individual,
    recordsAttendance: person.recordsAttendance,
  };
  act(() => root.render(<EmployeeSettings {...fields} />));
  await click(button("変更する")!);
  expect(host.textContent).toContain("勤怠を記録する");
  expect(host.textContent).toContain("管理監督者");
  act(() => root.render(<EmployeeSettings {...fields} leaveOnly />));
  expect(host.textContent).not.toContain("勤怠を記録する");
  expect(host.textContent).not.toContain("管理監督者");
  expect(host.textContent).toContain("個別");
});

it("勤怠オフの休暇設定で 2 月 29 日と所定労働を選べる", async () => {
  await list([person]);
  await click(button("休暇の設定")!);
  const dialog = host.querySelector("dialog[open]")!;
  await act(() => userEvent.selectOptions(dialog.querySelector("select[name=mode]")!, "common"));
  await act(() => userEvent.selectOptions(dialog.querySelector("select[name=month]")!, "2"));
  expect(dialog.querySelectorAll("select[name=day] option")).toHaveLength(29);
  expect(dialog.textContent).toContain("所定労働");
  expect(dialog.querySelectorAll("input[name=weekday]")).toHaveLength(7);
});

it("特別休暇を続けて足し、閉じたら空の欄を残さない", async () => {
  await list([person]);
  await click(button("休暇の設定")!);
  const names = () => host.querySelectorAll("dialog[open] input[name=special]").length;
  await click(button("特別休暇を追加")!);
  await click(button("特別休暇を追加")!);
  expect(names()).toBe(2);
  await click(button("追加を取り消す")!);
  expect(names()).toBe(1);
  await click(host.querySelector<HTMLElement>("dialog[open] button[aria-label=閉じる]")!);
  await click(button("休暇の設定")!);
  expect(names()).toBe(0);
});

it("予定か申請中があるときだけ申請可能の日数を並べる", () => {
  const row = { remaining: 10, available: 10, planned: 0, requested: 0, expiring: 0 };
  expect(balanceMetrics(row)).toEqual([["残日数", "10 日"]]);
  expect(balanceMetrics({ ...row, available: 7.5, planned: 2, requested: 0.5 })).toEqual([
    ["残日数", "10 日"],
    ["予定", "2 日"],
    ["申請中", "0.5 日"],
    ["申請可能", "7.5 日"],
  ]);
});

it("時間の残りと予定・申請中を同じ指標で表示する", () => {
  expect(
    balanceMetrics({
      remaining: 3,
      remainingMinutes: 240,
      planned: 0,
      plannedMinutes: 60,
      requested: 0,
      requestedMinutes: 120,
      available: 3,
      availableMinutes: 60,
      expiring: 0,
      expiringMinutes: 120,
    }),
  ).toEqual([
    ["残日数", "3 日と 4 時間"],
    ["予定", "1 時間"],
    ["申請中", "2 時間"],
    ["申請可能", "3 日と 1 時間"],
    ["90 日以内に期限", "2 時間"],
  ]);
});

it("振替は日付だけを選び、別の週だけ注意を表示する", async () => {
  mocks.preview.mockResolvedValue({
    ok: true,
    data: { calendarDays: 1, dates: [today, "2027-01-01"], error: null },
  });
  act(() =>
    root.render(
      <LeaveForm
        limit="2027-12-31"
        attendance
        hourly
        types={[{ id: "example", name: "慶弔休暇", paid: false }]}
      />,
    ),
  );
  await click(button("休暇を申請する")!);
  const select = host.querySelector("select")!;
  expect(select.textContent).toContain("慶弔休暇（無給）");
  expect(select.textContent).not.toContain("代休");
  await act(() => userEvent.selectOptions(select, "swap"));
  expect(host.querySelectorAll("input[type=date]")).toHaveLength(2);
  expect(host.querySelector("select[name=unit]")).toBeNull();
  expect(host.querySelector("textarea")).toBeNull();
  const work = host.querySelector<HTMLInputElement>("input[name=workOn]")!;
  const rest = host.querySelector<HTMLInputElement>("input[name=startsOn]")!;
  expect(work.value).toBe("");
  expect(rest.value).toBe("");
  await act(() => userEvent.type(work, today));
  await act(() => userEvent.type(rest, "2027-01-01"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(button("申請する")?.disabled).toBe(false);
  expect(host.textContent).not.toContain("時間外");
  mocks.preview.mockResolvedValue({
    ok: true,
    data: {
      calendarDays: 1,
      dates: [today, "2027-01-10"],
      error: null,
      warning: "週の上限を超えた分は時間外になります",
    },
  });
  await act(() => userEvent.clear(rest));
  await act(() => userEvent.type(rest, "2027-01-10"));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(host.textContent).toContain("時間外");
});
