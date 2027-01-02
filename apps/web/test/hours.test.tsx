// Requires features: hours customers
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { addDays } from "@niho-finance/ledger";
import type { HoursWeek, HoursMonth } from "@niho-finance/db";
import { HoursEditor } from "@/app/me/hours/editor";
import { HoursList } from "@/app/customers/hours/list";
import { hours } from "@/features/hours";
import { selfServiceItems } from "@/components/app-shell/nav-items";

vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("@/app/me/hours/actions", () => ({}));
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
const date = "2026-01-05" as const;
const week: HoursWeek = {
  date,
  start: date,
  today: "2026-01-10",
  closed: null,
  proxy: null,
  targets: [],
  unfilled: [date],
  attendance: true,
  prior: [],
  items: [{ key: "c:a", title: "営業", customerName: "", visible: true, open: true }],
  days: Array.from({ length: 7 }, (_, i) => ({
    date: addDays(date, i),
    revision: 0,
    rows: i ? [] : [{ key: "c:a", minutes: 90, note: "" }],
    work: i ? null : { employeeId: "a", date, minutes: 480, state: "finished" },
  })),
};
it("週と日の表示は共通の値を使い、勤怠の有無と確定を反映する", () => {
  const render = (data: HoursWeek) => renderToStaticMarkup(<HoursEditor data={data} />);
  const html = render(week);
  expect(html).toContain("md:table");
  expect(html).toContain("md:hidden");
  expect(html).toContain("残り 6:30");
  expect(html).toContain("未入力の日");
  expect(html).not.toContain("前の日と同じ");
  expect(render({ ...week, date: addDays(date, 1) })).toContain("前の日と同じ");
  expect(
    render({
      ...week,
      attendance: false,
      unfilled: [],
      days: week.days.map((d) => ({ ...d, work: null })),
    }),
  ).not.toContain("勤務時間");
  expect(render({ ...week, closed: "2026-01-31" })).toContain("確定済み");
});
it("全員の工数に表とカードを出す", () => {
  const data: HoursMonth = {
    month: "2026-01",
    today: "2026-01-10",
    attendance: true,
    closed: null,
    people: [],
    unregistered: [{ id: "a", name: "架空", worked: 60, missing: [date] }],
    deals: [],
  };
  const html = renderToStaticMarkup(<HoursList view="person" data={data} />);
  expect(html).toContain("xl:table");
  expect(html).toContain("xl:hidden");
  expect(html).toContain("利用者の登録がありません");
});
