import type { ActionItem } from "@niho-finance/db";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  actionHref,
  actionQuery,
  filterActionItems,
  selectedActionIndex,
} from "@/lib/action-center-view";
import { ActionSummary } from "../app/(app)/_home/action-summary";

const ROWS: ActionItem[] = [
  {
    key: "deadline:a",
    category: "deadline",
    kind: "deadline",
    date: "2026-12-10",
    dueDate: "2026-12-10",
    title: "期限 A",
    status: "未完了",
    label: "完了にする",
  },
  {
    key: "statement:a",
    category: "record",
    kind: "statement",
    date: "2026-12-12",
    walletId: "a",
    title: "サンプル Ａ",
    partner: "架空商事",
    amount: -3_300n,
    statementId: "a",
    documentId: "evidence",
    status: "領収書と明細がそろっています",
    label: "組み合わせを確認",
  },
  {
    key: "document:foreign",
    category: "record",
    kind: "document",
    date: "2026-12-13",
    title: "海外SaaS領収書",
    foreignAmount: { currency: "USD", amount: "12.340" },
    status: "読み取りを要確認",
    label: "証憑を確認",
  },
];

describe("要対応", () => {
  it("preserves old source filters and the search text in URLs", () => {
    expect(actionHref(actionQuery({ tab: "record", source: "documents", q: "3300" }))).toBe(
      "/actions?category=record&source=document&q=3300",
    );
    expect(actionQuery({ tab: "waiting" }).category).toBe("waiting");
    expect(actionQuery({ category: "record" }).source).toBe("");
  });

  it("finds normalized descriptions, partners and signed integer yen", () => {
    for (const q of ["サンプル a", "架空商事", "−３，３００円"]) {
      expect(filterActionItems(ROWS, actionQuery({ q }))).toEqual([ROWS[1]]);
    }
    expect(filterActionItems(ROWS, actionQuery({ category: "sales", q: "3300" }))).toEqual([]);
    expect(filterActionItems(ROWS, actionQuery({ q: "usd 12.340" }))).toEqual([ROWS[2]]);
    expect(
      filterActionItems(ROWS, actionQuery({ category: "record", source: "document", wallet: "a" })),
    ).toEqual([ROWS[1]]);
  });

  it("selects the next row on return after the previous row was handled", () => {
    const query = actionQuery({ item: "deadline:a", next: "statement:a" });
    expect(selectedActionIndex(ROWS, query)).toBe(0);
    expect(selectedActionIndex(ROWS.slice(1), query)).toBe(0);
    expect(actionHref({ category: "waiting", item: "wait:a", next: "wait:b" })).toBe(
      "/actions?category=waiting&item=wait%3Aa&next=wait%3Ab",
    );
  });

  it("renders the common counts and urgent item links, including the exact filter", () => {
    const html = renderToStaticMarkup(
      createElement(ActionSummary, {
        today: "2026-12-15",
        total: 2,
        counts: { record: 1, sales: 0, payment: 0, deadline: 1 },
        urgent: ROWS,
      }),
    );
    expect(html).toContain("2 件");
    expect(html).toContain("2026/12/10");
    expect(html).toContain("5 日超過");
    expect(html).toContain("−3,300 円");
    expect(html).toContain("/actions?category=record&amp;item=statement%3Aa");
    expect(html).not.toContain("組み合わせを確認");
  });
});
