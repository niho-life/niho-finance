// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PrepaidExpenses } from "../app/(app)/closing/_components/monthly-adjustments";
import { MonthlyReview } from "../app/(app)/closing/_components/monthly-review";
import { loadMonthlyReview, getMonthlyCloseAvailability } from "@niho-finance/db";
import type * as Db from "@niho-finance/db";

vi.mock("@niho-finance/db", async (actual) => ({
  ...(await actual<typeof Db>()),
  loadMonthlyReview: vi.fn().mockResolvedValue({
    statements: 0,
    statementGaps: 0,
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
    ended: true,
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
    await MonthlyReview({ canChangeClose: true, params: { month: "2026-12" }, canRecord: true }),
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
  expect(host.textContent).not.toContain("締めを戻すときは");
  expect(host.textContent).not.toContain("月次の決算整理");
});

it("記録の未完了に取込待ちの口座を数え、取込へ案内する", async () => {
  const review = vi.mocked(loadMonthlyReview);
  const baseline = await review({} as Db.Db, "2026-12-01", "2026-12-31", "2027-01-01");
  review.mockResolvedValueOnce({ ...baseline, statementGaps: 2, statements: 1 });
  const html = renderToStaticMarkup(
    await MonthlyReview({ canChangeClose: true, params: { month: "2026-12" }, canRecord: true }),
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  expect(host.querySelector("summary")?.textContent).toBe("3 件を確認する");
  expect(host.querySelector('a[href="/imports"]')?.textContent).toBe("明細の取り込み 2 口座");
});

it("does not show a monthly close control to a viewer", async () => {
  const html = renderToStaticMarkup(
    await MonthlyReview({ canChangeClose: true, params: { month: "2026-12" }, canRecord: false }),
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
          count: 0,
          total: 10000n,
          later: false,
          cancelReason: null,
          rows: [
            {
              name: "工具",
              disposalReason: null,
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
      await MonthlyReview({ canChangeClose: true, params: { month: "2026-12" }, canRecord }),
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

it("前期末へのリンクと費用・返金・振替を分けて表示する", () => {
  const row = {
    scheduleId: "fixture",
    name: "利用料",
    partner: null,
    partnerId: null,
    total: 13200n,
    remaining: 0n,
    long: 0n,
    short: 0n,
    amount: 0n,
    current: 2200n,
    refund: 11000n,
    transfer: 0n,
    move: 0n,
    cancelled: true,
    previous: 0,
    endMonth: "2023-03",
    months: 2,
    cumulative: 2200n,
    later: false,
    missingMonth: null,
    paymentMonth: "2022-04",
    startMonth: "2022-04",
    monthsTotal: 12,
  };
  const pending = {
    ...row,
    scheduleId: "next",
    current: 0n,
    refund: 0n,
    cancelled: false,
    remaining: 13200n,
    long: 13200n,
    move: 4400n,
    missingMonth: "2023-03",
  };
  const data = {
    rows: [row, pending],
    eligible: [pending],
    proposals: [pending],
    registered: [row],
    partners: [],
    balances: [],
    posted: true,
    later: false,
    missingMonth: "2023-03",
    total: 2200n,
    refund: 11000n,
    transfer: 0n,
    move: 4400n,
  };
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<PrepaidExpenses data={data} month="2023-04" canRecord />);
  expect(host.textContent).toContain("登録済み 2,200 円");
  expect(host.textContent).toContain("返金 11,000 円");
  expect(host.textContent).toContain("振替 4,400 円");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/closing?tab=review&month=2023-03");
  expect(host.querySelector("a")?.textContent).toBe("2023-03 の前払費用を先に登録してください");
  expect(host.querySelector("button")?.textContent).toBe("取り消す");
});

it("締め済みの月は管理者だけが該当期の締めを開ける", async () => {
  for (const canChangeClose of [true, false]) {
    vi.mocked(getMonthlyCloseAvailability).mockResolvedValueOnce({
      state: "closed",
      canReopen: true,
      no: 43,
      target: "2026-12-31",
      ended: true,
    });
    const html = renderToStaticMarkup(
      await MonthlyReview({
        params: { month: "2026-12" },
        canRecord: true,
        canChangeClose,
      }),
    );
    expect(html.includes("/settings/fiscal-years?close=43")).toBe(canChangeClose);
    expect(html.includes("締め日を変える")).toBe(canChangeClose);
  }
});
