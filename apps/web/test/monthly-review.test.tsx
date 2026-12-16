// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { MonthlyReview } from "../app/(app)/closing/_components/monthly-review";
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
  loadMonthlyBookChecks: vi.fn().mockResolvedValue({ open: [], confirmed: [], hidden: [] }),
  loadReportSource: vi.fn().mockResolvedValue({}),
  loadAgingReport: vi.fn().mockResolvedValue({ oldest: 0n }),
}));
vi.mock("@/lib/data", () => ({ db: vi.fn().mockResolvedValue({}) }));
vi.mock("next/navigation", () => ({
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
});
