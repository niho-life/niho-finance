import type { ActionItem, CalendarGroup } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import { nextDeadlines } from "@/app/(app)/_home/next-deadlines";

const deadline = (id: string, dueDate: CalendarGroup["open"][number]["dueDate"]) =>
  ({ id, title: `期限 ${id}`, dueDate, managedBy: "calendar" }) as CalendarGroup["open"][number];
const groups: CalendarGroup[] = [
  {
    fiscalYear: null,
    open: [deadline("a", "2027-01-20"), deadline("b", "2027-01-31")],
    completed: [],
  },
];
const payroll: ActionItem = {
  key: "unconfirmed-payroll:2026-12",
  category: "deadline",
  kind: "deadline",
  date: "2026-12-25",
  dueDate: "2026-12-25",
  title: "2026 年 12 月の給与",
  status: "未確定",
  label: "給与を確定する",
  href: "/payroll/runs/new?month=2026-12",
};

describe("ホームの次の期限 (05 §2.1)", () => {
  it("未確定の給与を期限の順に並べ、計算の画面へ進める", () => {
    expect(nextDeadlines(groups, [payroll]).map(({ title, href }) => [title, href])).toEqual([
      ["2026 年 12 月の給与の確定", "/payroll/runs/new?month=2026-12"],
      ["期限 a", "/calendar#deadline-a"],
      ["期限 b", "/calendar#deadline-b"],
    ]);
  });

  it("ほかの要対応は出さず、3 件までにする", () => {
    const other: ActionItem = { ...payroll, key: "calendar:a" };
    expect(nextDeadlines(groups, [other])).toHaveLength(2);
    const many = [
      { ...groups[0]!, open: ["1", "2", "3", "4"].map((id) => deadline(id, "2027-02-01")) },
    ];
    expect(nextDeadlines(many, []).map(({ key }) => key)).toEqual(["1", "2", "3"]);
  });
});
