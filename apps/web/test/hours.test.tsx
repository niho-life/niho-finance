// @vitest-environment jsdom
// Requires features: hours customers
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { addDays } from "@niho-finance/ledger";
import type { HoursCalendar, HoursReport } from "@niho-finance/db";
import { Calendar } from "@/app/me/hours/calendar";
import { HoursList } from "@/app/customers/hours/list";
import { hours } from "@/features/hours";
import { selfServiceItems } from "@/components/app-shell/nav-items";

const actions = vi.hoisted(() => ({ hoursAction: vi.fn(), reloadHoursAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/me/hours/actions", () => actions);
vi.mock("@/app/customers/hours/actions", () => ({}));
vi.mock("@/app/customers/actions", () => ({}));

it("利用者の入口と全員のタブを出し分ける", () => {
  const visible = hours.customerTab!.visible;
  expect(visible(false, { role: "owner" })).toBe(false);
  expect(visible(true, { role: "accountant", customerAccess: true })).toBe(true);
  expect(visible(true, { role: "employee", customerAccess: true })).toBe(false);
  const access = {
    hasEmployee: false,
    attendance: false,
    payslips: false,
    expenseRequests: false,
    hasYearEndRequest: false,
    hours: true,
    payrollOnly: false,
  };
  const show = (options: typeof access) =>
    selfServiceItems(options).some((x) => x.href === "/me/hours");
  expect(show(access)).toBe(true);
  expect(show({ ...access, hours: false })).toBe(false);
  expect(show({ ...access, payrollOnly: true })).toBe(false);
});
const date = "2026-01-04" as const;
const week: HoursCalendar = {
  date,
  view: "week",
  start: date,
  end: "2026-01-10",
  today: "2026-01-09",
  closed: null,
  proxy: null,
  unfilled: [date],
  attendance: true,
  prior: [],
  items: [{ key: "c:a", title: "営業", customerName: "", visible: true, open: true }],
  days: Array.from({ length: 7 }, (_, i) => ({
    date: addDays(date, i),
    inPeriod: true,
    off: !i,
    revision: 0,
    rows: i ? [] : [{ key: "c:a", minutes: 90, note: "" }],
    work: i ? null : { employeeId: "a", date, minutes: 480, state: "finished" },
  })),
};
it("週と月の工数、勤怠と確定・未来の日を出し分ける", () => {
  const render = (data: HoursCalendar) => renderToStaticMarkup(<Calendar data={data} />);
  const html = render(week);
  expect(html).toContain("勤務 8:00");
  expect(html).toContain("未入力の日");
  expect(html).toContain("今日より後");
  expect(html.match(/工数を追加/g)).toHaveLength(7);
  expect(render({ ...week, closed: "2026-01-31" })).not.toContain("工数を追加");
  expect(
    render({ ...week, attendance: false, days: week.days.map((d) => ({ ...d, work: null })) }),
  ).not.toContain("勤務");
  const month = render({
    ...week,
    view: "month",
    days: week.days.map((d) => ({
      ...d,
      rows: d.rows.concat([1, 2, 3].map((i) => ({ key: "c:" + i, minutes: 30, note: "" }))),
    })),
    items: [...week.items, ...[1, 2, 3].map((i) => ({ ...week.items[0]!, key: "c:" + i }))],
  });
  expect(month).toContain("ほか 1 件");
});
it("全員の工数は未入力と列の合計を出す", () => {
  const data: HoursReport = {
    month: "2026-01",
    unit: "day",
    today: "2026-01-10",
    attendance: true,
    closed: null,
    columns: [
      { key: date, off: true },
      { key: "2026-01-05", off: false },
    ],
    peopleOptions: [],
    dealOptions: [],
    userIds: [],
    dealIds: [],
    people: [
      {
        id: "a",
        name: "架空",
        proxy: false,
        project: 0,
        internal: 90,
        total: 90,
        worked: 480,
        missing: ["2026-01-05"],
        rows: [],
        days: [],
        columns: { [date]: 90 },
      },
    ],
    unregistered: [{ id: "b", name: "架空", worked: 60, missing: [date] }],
    deals: [],
  };
  const render = (data: HoursReport) => renderToStaticMarkup(<HoursList by="person" data={data} />);
  const html = render(data);
  expect(html).toContain("<table");
  expect(html).toContain("未入力");
  expect(html).toContain("利用者の登録がありません");
  expect(html.split("<tfoot")[1]).toContain("1:30");
  expect(render({ ...data, attendance: false, unregistered: [] })).not.toContain("勤務時間");
});

it("版の競合後に入力した時間を保ち、別の行と最新の版を取り込む", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const click = async (text: string) => {
    const button = [...node.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
    expect(button).toBeDefined();
    await act(async () => {
      button!.click();
      await Promise.resolve();
    });
  };
  const asksBeforeLeaving = () =>
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const latest = {
    ...week,
    items: [...week.items, { ...week.items[0]!, key: "c:b", title: "会議" }],
    days: week.days.map((d) =>
      d.date === date
        ? { ...d, revision: 2, rows: [...d.rows, { key: "c:b", minutes: 45, note: "" }] }
        : d,
    ),
  };
  actions.hoursAction
    .mockResolvedValueOnce({ ok: false, error: "工数が変更されました" })
    .mockResolvedValueOnce({ ok: true, data: [{ date, revision: 3 }] });
  actions.reloadHoursAction.mockResolvedValue({ ok: true, data: latest });
  try {
    act(() => root.render(<Calendar data={week} />));
    act(() => node.querySelector<HTMLButtonElement>("button[draggable=true]")!.click());
    expect(asksBeforeLeaving()).toBe(false);
    await click("＋15 分");
    expect(asksBeforeLeaving()).toBe(true);
    await click("保存");
    expect(node.querySelector("dialog")?.textContent).toContain("ほかの画面で変更されました");
    await click("読み直す");
    expect(node.querySelector("dialog")?.textContent).toContain("1:45");
    expect(node.querySelector("dialog")?.textContent).toContain("会議");
    await click("保存");
    expect(actions.hoursAction).toHaveBeenLastCalledWith({
      days: [
        {
          date,
          expectedRevision: 2,
          rows: [
            { categoryId: "b", minutes: 45, note: "" },
            { categoryId: "a", minutes: 105, note: "" },
          ],
        },
      ],
    });
    expect(node.querySelector("dialog")).toBeNull();
    expect(asksBeforeLeaving()).toBe(false);
  } finally {
    act(() => root.unmount());
    node.remove();
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.unstubAllGlobals();
  }
});
