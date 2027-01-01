import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import ActionsPage from "@/app/(app)/actions/page";

const state = vi.hoisted(() => ({ rows: 0 }));
function Details() {
  return null;
}
vi.mock("@/features", () => ({
  get features() {
    return [{ actionDetails: Details }];
  },
}));
vi.mock("@/lib/shell", () => ({ loadShell: () => ({ today: "2027-01-02" }) }));
vi.mock("@/lib/data", () => ({ loadCompanyFeatures: () => ({ books: true }) }));
vi.mock("@/lib/authz", () => ({ currentUser: () => ({ state: "registered", role: "owner" }) }));
vi.mock("@/lib/actions", () => ({
  loadActions: () => {
    const items = Array.from({ length: state.rows }, (_, index) => ({
      key: `deadline:${index}`,
      kind: "deadline",
      category: "deadline",
      title: `架空の期限 ${index}`,
    }));
    return {
      total: items.length,
      counts: { record: 0, sales: 0, payment: 0, deadline: 0 },
      waiting: [],
      items,
    };
  },
}));

async function details(rows: number) {
  state.rows = rows;
  const page = (await ActionsPage({
    params: Promise.resolve({}),
    searchParams: Promise.resolve({ page: "2" }),
  })) as ReactElement<{ children: ReactNode }>;
  return Children.toArray(page.props.children).find(
    (child): child is ReactElement<{ query: { page: number } }> =>
      isValidElement(child) && child.type === Details,
  )!;
}

it("最後のページの最後の 1 件を終えても、一覧を作り直さず取消を残す", async () => {
  const before = await details(51);
  const after = await details(50);
  expect([before.props.query.page, after.props.query.page]).toEqual([2, 1]);
  expect(after.key).toBe(before.key);
});
