import type { ActionItem } from "@niho-finance/db";
import { describe, expect, it } from "vitest";
import {
  actionHref,
  actionQuery,
  actionReturn,
  actionWorkHref,
  filterActionItems,
  selectedActionIndex,
} from "@/lib/action-center-view";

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
  it("資料の確認を期限で絞り込み、資料の詳細を開く", () => {
    const row: ActionItem = {
      ...ROWS[0]!,
      key: "library:item",
      title: "資料の確認: 規程",
      href: "/library/item",
      label: "資料を開く",
    };
    const query = actionQuery({ category: "deadline", q: "規程" });
    expect(filterActionItems([...ROWS, row], query)).toEqual([row]);
    expect(actionWorkHref(row.href!, query)).toBe("/library/item");
  });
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
});

describe("action list returns", () => {
  it("keeps the filter and fragment and selects the next row after completion", () => {
    const query = actionQuery({
      category: "payment",
      q: "架空商店",
      page: "2",
      item: "payable:a",
      next: "payable:b",
    });
    const href = actionWorkHref("/expenses/payables/a?mode=payment#withholding", query);
    const target = new URL(href, "https://example.com");
    expect(target.hash).toBe("#withholding");
    expect(target.searchParams.get("mode")).toBe("payment");
    const result = actionReturn(target.searchParams.get("actionReturn") ?? undefined);
    expect(result?.back).toEqual({ href: actionHref(query), label: "要対応" });
    expect(result?.completed).toBe(actionHref({ ...query, item: "payable:b", next: "" }));
  });

  it("keeps a document conversion's source and accepts only the action list as a return", () => {
    const target = new URL(
      actionWorkHref("/invoices/new?type=invoice&from=quote-a", actionQuery({ item: "invoice:a" })),
      "https://example.com",
    );
    expect(target.searchParams.get("from")).toBe("quote-a");
    expect(actionReturn(target.searchParams.get("actionReturn") ?? undefined)?.completed).toBe(
      "/actions",
    );
    for (const value of [
      "https://example.com/actions",
      "//example.com/actions",
      "/actions/other",
    ]) {
      expect(actionReturn(value)).toBeNull();
    }
  });
});

it.each([
  "/invoices/recurring/due",
  "/invoices/recurring/a",
  "/sales/invoices/recurring/a",
  "/payroll/bonuses/a",
  "/payroll/bonus/a",
  "/payables/contracts/a#renewal",
])("要対応に戻る %s", (href) => {
  const query = actionQuery({ item: "deadline:a", category: "deadline", q: "架空" });
  const target = new URL(actionWorkHref(href, query), "https://example.test");
  expect(actionReturn(target.searchParams.get("actionReturn") ?? undefined)?.back.href).toBe(
    actionHref(query),
  );
  expect(target.hash).toBe(href.includes("#") ? "#renewal" : "");
});
