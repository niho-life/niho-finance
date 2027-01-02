// @vitest-environment jsdom
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { BOOK, FY1_YEAR } from "../../../packages/reports/test/fixtures/book";
import { MonthlyStatement } from "../app/(app)/reports/_components/monthly-statement";
import { buildMonthlyView } from "../app/(app)/reports/_lib/monthly-view";
import { parseReportParams } from "../app/(app)/reports/_lib/query";
import { formatAmountDisplay, formatMonth } from "../lib/format";

vi.mock("../app/(app)/reports/_components/reports-frame", () => ({
  ReportsFrame: ({ children }: { children: ReactNode }) => children,
}));

it.each(["income-statement", "balance-sheet"] as const)(
  "opens each non-zero %s account at the displayed dates",
  (tab) => {
    const params = parseReportParams({}, BOOK);
    const period = {
      ...FY1_YEAR,
      preset: "month" as const,
      from: "2026-12-01" as const,
      to: "2026-12-31" as const,
      segmentId: "seg:contract",
    };
    const view = buildMonthlyView(BOOK, period, { ...params, monthlyStatement: tab });
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <MonthlyStatement tab={tab} period={period} params={params} source={BOOK} />,
    );
    const { columns, rows } = view.report;
    const segment = tab === "balance-sheet" ? null : period.segmentId;
    const rendered = host.querySelectorAll("[role=row]");
    for (const row of rows) {
      if (row.kind === "section") continue;
      const element = [...rendered].find(
        (el) => el.querySelector("[role=rowheader]")?.textContent === row.label,
      )!;
      const cells = element.querySelectorAll("[role=cell]");
      const check = (link: HTMLAnchorElement, index?: number) => {
        const column = index === undefined ? undefined : columns[index];
        const url = new URL(link.href, "https://example.com");
        expect(url.pathname).toBe("/reports/ledger");
        expect(Object.fromEntries(url.searchParams)).toEqual({
          fy: String(period.fiscalYear.no),
          period: "custom",
          account: row.accountId,
          adjustments: "include",
          from: column?.from ?? columns[0]!.from,
          to: column?.to ?? columns.at(-1)!.to,
          ...(segment ? { segment } : {}),
        });
      };
      if (row.accountId) check(element.querySelector("a")!);
      for (const [index, amount] of row.value.entries()) {
        const link = cells[index]!.querySelector("a");
        if (row.kind !== "account" || amount === 0n) {
          expect(link).toBeNull();
          continue;
        }
        check(link!, index);
        const column = columns[index];
        const label = column ? formatMonth(column.from) : "合計";
        expect(link!.textContent).toBe(formatAmountDisplay(amount));
        expect(link!.getAttribute("aria-label")).toBe(`${row.label} ${label} ${link!.textContent}`);
      }
    }
  },
);
