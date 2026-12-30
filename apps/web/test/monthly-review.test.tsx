// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { MonthlyReview } from "../app/(app)/closing/_components/monthly-review";
import { loadMonthlyReview } from "@niho-finance/db";
import type * as Db from "@niho-finance/db";

vi.mock("@niho-finance/db", async (actual) => ({
  ...(await actual<typeof Db>()),
  loadMonthlyReview: vi.fn().mockResolvedValue({
    statements: 0,
    evidence: 0,
    waiting: 0,
    originals: 0,
    balances: [],
    balanceRows: [],
    deadlines: 0,
    receivables: 0,
    expenseReports: { count: 0, amount: 0n },
    payroll: [],
  }),
  getMonthlyCloseAvailability: vi.fn().mockResolvedValue({
    state: "available",
    fiscalYearId: "fixture-year",
    no: 43,
    target: "2026-12-31",
  }),
  loadMonthlyBookChecks: vi.fn().mockResolvedValue({ open: [], confirmed: [], hidden: [] }),
  loadReportSource: vi.fn().mockResolvedValue({}),
  loadAgingReport: vi.fn().mockResolvedValue({ oldest: 0n }),
}));
vi.mock("@/lib/data", () => ({ db: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/authz", () => ({
  payrollVisibility: vi.fn().mockResolvedValue({ payrollDetail: true }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/closing",
  useSearchParams: () => new URLSearchParams(),
}));

it("shows two completed rows for the monthly close", async () => {
  const html = renderToStaticMarkup(
    await MonthlyReview({ params: { month: "2026-12" }, canRecord: true }),
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  const rows = [...host.querySelectorAll('section[aria-labelledby="review-checks"] > ul > li')];
  expect(rows).toHaveLength(2);
  expect(rows[0]?.textContent).toContain("✓ 0 件");
  expect(rows[1]?.textContent).toContain("✓ 差なし・超過なし");
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toContain(
    "12月を締める",
  );
  expect(host.textContent).toContain("設定 › 会計期間");
  expect(host.textContent).not.toContain("月次の決算整理");
});

it("does not show a monthly close control to a viewer", async () => {
  const html = renderToStaticMarkup(
    await MonthlyReview({ params: { month: "2026-12" }, canRecord: false }),
  );
  expect(html).not.toContain("月次の締め");
  expect(html).not.toContain("12月を締める");
});

it.each([true, false])(
  "月次の決算整理は締めの前に表示し、経理だけが登録できる %s",
  async (canRecord) => {
    const review = vi.mocked(loadMonthlyReview);
    const baseline = await review({} as Db.Db, "2026-12-01", "2026-12-31", "2026-12-31");
    review.mockResolvedValueOnce({
      ...baseline,
      adjustments: {
        enabled: true,
        date: "2026-12-31",
        fiscalYearId: "fixture-year",
        pending: 2,
        depreciation: {
          posted: false,
          total: 10000n,
          later: false,
          rows: [
            {
              name: "工具",
              assetId: "asset",
              amount: 10000n,
              cumulative: 10000n,
              annual: 40000n,
              months: 3,
            },
          ],
        },
        inventory: { opening: 30000n, ending: null },
        prepaid: null,
      },
    });
    const html = renderToStaticMarkup(
      await MonthlyReview({ params: { month: "2026-12" }, canRecord }),
    );
    const host = document.createElement("div");
    host.innerHTML = html;
    const section = host.querySelector('section[aria-labelledby="monthly-adjustments"]')!;
    expect(section.textContent).toContain("未登録 1 件");
    expect(section.textContent).toContain("10,000 円");
    expect(section.textContent).toContain("棚卸");
    expect(section.querySelectorAll("button")).toHaveLength(canRecord ? 2 : 0);
    if (canRecord)
      expect(section.nextElementSibling?.getAttribute("aria-labelledby")).toBe("monthly-close");
  },
);
