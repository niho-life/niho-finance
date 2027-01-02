import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generateMetadata as closingMetadata } from "@/app/(app)/closing/page";
import { generateMetadata as recordMetadata } from "@/app/(app)/entries/new/page";
import { metadata as booksMetadata } from "@/app/(app)/entries/page";
import { metadata as deadlinesMetadata } from "@/app/(app)/calendar/page";
import { RECORD_GROUPS } from "@/components/app-shell/record-items";
import {
  type NavItem,
  BOTTOM_TAB_ITEMS,
  CLOSING_TABS,
  isActiveItem,
  isActivePath,
  isMorePath,
  itemsInUse,
  MORE_GROUPS,
  MORE_SETTINGS_ITEM,
  NAV_ITEMS,
  SETTINGS_NAV_ITEM,
  selfServiceItems,
  VIEWER_NAV_ITEMS,
} from "@/components/app-shell/nav-items";
import { canonicalNavigationRewrite, legacyNavigationTarget } from "@/lib/navigation-routes";

const spec = readFileSync(
  path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../docs/design/10-settings-and-setup.md",
  ),
  "utf8",
);

/** The rows of the first table after `marker`, as [group, items…]. */
function tableAfter(marker: string): [string, string[]][] {
  const start = spec.indexOf(marker);
  expect(start, marker).toBeGreaterThanOrEqual(0);
  const lines = spec.slice(start).split("\n");
  const first = lines.findIndex((line) => line.trim().startsWith("|"));
  const rows: [string, string[]][] = [];
  for (const line of lines.slice(first + 2)) {
    if (!line.trim().startsWith("|")) break;
    const [group = "", items = ""] = line
      .trim()
      .slice(1, -1)
      .split("|")
      .map((cell) => cell.trim());
    rows.push([group, items.split("、")]);
  }
  return rows;
}

const labels = (items: readonly { label: string }[]) => items.map((item) => item.label);
const pathname = (value: string | null) => (value ? new URL(value).pathname : null);

describe("navigation", () => {
  it("matches the 10 §1 PC navigation table, with 設定 at the bottom", () => {
    expect(tableAfter("**ナビの群**")).toEqual([
      ["通常", labels(NAV_ITEMS)],
      ["（最下部）", ["管理者・経理の名前と役割", SETTINGS_NAV_ITEM.label]],
    ]);
    expect(labels(NAV_ITEMS)).toEqual([
      "ホーム",
      "要対応",
      "売上・請求",
      "顧客・案件",
      "経費・支払",
      "契約書",
      "資料",
      "給与",
      "帳簿",
      "月次・決算",
    ]);
  });

  it("uses the navigation and tab names in page metadata", async () => {
    expect(booksMetadata.title).toBe(NAV_ITEMS.find(({ href }) => href === "/books")?.label);
    expect(deadlinesMetadata.title).toBe(CLOSING_TABS[1].label);
    for (const { key, label } of CLOSING_TABS) {
      const metadata = await closingMetadata({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({ tab: key }),
      });
      expect(metadata.title).toBe(label);
    }
    for (const { label, href } of Object.values(RECORD_GROUPS)) {
      const { title } = await recordMetadata({
        params: Promise.resolve({}),
        searchParams: Promise.resolve({
          type: new URL(href, "https://finance.example").searchParams.get("type")!,
        }),
      });
      expect(title).toBe(label === "振替・伝票" ? "振替を記録" : `${label}を記録`);
    }
  });

  it("matches the 10 §1 その他 sections and keeps a summary for every row", () => {
    expect(tableAfter("**「その他」（`/more`）**")).toEqual([
      ...MORE_GROUPS.map((group) => [group.label, labels(group.items)]),
      ["（最後）", ["管理者・経理の名前と役割", MORE_SETTINGS_ITEM.label]],
    ]);
    for (const item of [...MORE_GROUPS.flatMap((group) => group.items), MORE_SETTINGS_ITEM]) {
      expect(item.summary, item.label).not.toBe("");
    }
  });

  it("uses the five phone destinations in order and counts only 要対応", () => {
    expect(labels(BOTTOM_TAB_ITEMS)).toEqual(["ホーム", "要対応", "帳簿"]);
    expect(NAV_ITEMS.filter((item) => item.showCount).map((item) => item.label)).toEqual([
      "要対応",
    ]);
    expect(labels(VIEWER_NAV_ITEMS)).toEqual(["要対応", "帳簿", "固定資産台帳", "書き出し"]);
    expect(VIEWER_NAV_ITEMS[1]?.href).toBe("/books?tab=reports");
  });

  it("makes その他 current on its sections and not on the bottom tabs", () => {
    for (const path of [
      "/more",
      "/search",
      "/me",
      "/me/expenses/new",
      "/me/payslips",
      "/sales",
      "/sales/invoices/inv-1",
      "/expenses",
      "/payroll",
      "/attendance/settings",
      "/closing",
      "/settings/export",
    ]) {
      expect(isMorePath(path), path).toBe(true);
    }
    for (const path of ["/", "/actions", "/books", "/books/transactions/entry-1"]) {
      expect(isMorePath(path), path).toBe(false);
    }
  });

  it("marks each canonical route and nested screen as the current item", () => {
    const books = NAV_ITEMS.find((item) => item.label === "帳簿");
    const actions = NAV_ITEMS.find((item) => item.label === "要対応");
    expect(books).toBeDefined();
    expect(actions).toBeDefined();
    expect(isActiveItem("/books/transactions/entry-1", books!)).toBe(true);
    expect(isActiveItem("/actions", actions!)).toBe(true);
    const payroll = NAV_ITEMS.find((item) => item.label === "給与");
    expect(isActiveItem("/payroll/employees/person", payroll!)).toBe(true);
    expect(isActivePath("/", "/")).toBe(true);
    expect(isActivePath("/entries-old", "/entries")).toBe(false);
  });
});

describe("navigation URL compatibility", () => {
  const url = (path: string) => new URL(path, "https://finance.example");

  it("redirects old task URLs and preserves their query conditions", () => {
    expect(legacyNavigationTarget(url("/statements?wallet=w1&page=2"))?.toString()).toBe(
      "https://finance.example/actions?wallet=w1&page=2&category=record&source=statement",
    );
    expect(
      legacyNavigationTarget(url("/entries/new?type=expense&date=2026-12-01"))?.toString(),
    ).toBe("https://finance.example/record?type=expense&date=2026-12-01");
    expect(
      pathname(legacyNavigationTarget(url("/documents?tab=voided&q=receipt"))?.toString() ?? null),
    ).toBe("/books");
    expect(
      pathname(
        legacyNavigationTarget(url("/reports/trial-balance?period=month"))?.toString() ?? null,
      ),
    ).toBe("/books");
    expect(legacyNavigationTarget(url("/entries/entry-1/correct"))?.pathname).toBe(
      "/books/transactions/entry-1/correct",
    );
    expect(legacyNavigationTarget(url("/documents/doc-1"))?.pathname).toBe("/books/evidence/doc-1");
    for (const path of [
      "/invoices/new",
      "/invoices/inv-1",
      "/invoices/inv-1/edit",
      "/invoices/inv-1/pdf",
      "/receivables/manual/trade-1",
    ]) {
      expect(legacyNavigationTarget(url(path)), path).toBeNull();
    }
    expect(legacyNavigationTarget(url("/invoices?type=quote&status=void"))?.toString()).toBe(
      "https://finance.example/sales?queue=all&type=quote&period=all&status=void",
    );
    expect(legacyNavigationTarget(url("/receivables?from=home"))?.pathname).toBe("/sales");
    const statementTab = legacyNavigationTarget(
      url("/receivables?tab=statements&view=partial&target=inv-1&page=3"),
    );
    expect(statementTab?.toString()).toBe(
      "https://finance.example/sales?queue=receivable&type=invoice&period=all&tab=statements&target=inv-1&view=partial&page=3",
    );
    expect(legacyNavigationTarget(url("/payables?page=2"))?.pathname).toBe("/expenses");
    expect(legacyNavigationTarget(url("/payables/apply?statement=st-1"))?.pathname).toBe(
      "/expenses/payables/apply",
    );
    expect(legacyNavigationTarget(url("/expenses/new"))?.pathname).toBe("/expenses/claims/new");
    expect(legacyNavigationTarget(url("/calendar?year=2026"))?.pathname).toBe("/closing");
    expect(legacyNavigationTarget(url("/imports/csv?wallet=w1"))?.toString()).toBe(
      "https://finance.example/books?tab=statements&action=import",
    );
    expect(legacyNavigationTarget(url("/expenses"))).toBeNull();
    expect(legacyNavigationTarget(url("/expenses?queue=due&period=all"))).toBeNull();
    expect(legacyNavigationTarget(url("/closing"))?.searchParams.get("tab")).toBe("review");
    expect(legacyNavigationTarget(url("/closing?year=2"))?.searchParams.get("tab")).toBe(
      "year-end",
    );
    expect(legacyNavigationTarget(url("/closing?tab=monthly"))?.searchParams.get("tab")).toBe(
      "year-end",
    );
  });

  it("internally rewrites canonical screens to existing content without changing the URL", () => {
    expect(
      legacyNavigationTarget(
        url("/actions?tab=record&wallet=w1&status=registered"),
      )?.searchParams.get("tab"),
    ).toBe("statements");
    expect(
      legacyNavigationTarget(
        url("/actions?tab=record&source=documents&amountMin=1000"),
      )?.searchParams.get("amountMin"),
    ).toBe("1000");
    expect(canonicalNavigationRewrite(url("/actions?tab=record"))).toBeNull();
    expect(canonicalNavigationRewrite(url("/actions?tab=waiting"))).toBeNull();
    expect(canonicalNavigationRewrite(url("/actions?tab=record&source=documents"))).toBeNull();
    expect(canonicalNavigationRewrite(url("/actions/statements"))?.pathname).toBe("/statements");
    expect(canonicalNavigationRewrite(url("/record?type=expense"))?.pathname).toBe("/entries/new");
    expect(canonicalNavigationRewrite(url("/books?tab=transactions"))?.pathname).toBe("/entries");
    expect(
      canonicalNavigationRewrite(url("/books?tab=statements"))?.searchParams.get("status"),
    ).toBe("registered");
    expect(
      canonicalNavigationRewrite(url("/books?tab=evidence&state=voided"))?.searchParams.get("tab"),
    ).toBe("voided");
    expect(canonicalNavigationRewrite(url("/sales?queue=receivable"))).toBeNull();
    expect(canonicalNavigationRewrite(url("/sales/send?id=inv-1"))).toBeNull();
    const statementTab = legacyNavigationTarget(
      url("/sales?tab=receivables&view=statements&target=inv-1"),
    );
    expect(statementTab?.toString()).toBe(
      "https://finance.example/sales?queue=receivable&type=invoice&period=all&tab=statements&target=inv-1",
    );
    expect(
      legacyNavigationTarget(url("/sales?tab=invoices&type=invoice"))?.searchParams.get("queue"),
    ).toBe("all");
    expect(canonicalNavigationRewrite(url("/sales/invoices/new"))?.pathname).toBe("/invoices/new");
    expect(canonicalNavigationRewrite(url("/expenses?tab=payables"))?.pathname).toBe("/payables");
    expect(canonicalNavigationRewrite(url("/expenses/claims/new"))?.pathname).toBe("/expenses/new");
    expect(canonicalNavigationRewrite(url("/closing?tab=deadlines"))?.pathname).toBe("/calendar");
  });
});

it("shows the year-end tab only to a person with a request", () => {
  const hasTab = (hasEmployee: boolean, hasYearEndRequest: boolean, payrollOnly = false) =>
    selfServiceItems({
      payrollOnly,
      hasEmployee,
      attendance: false,
      hasYearEndRequest,
      expenseRequests: true,
      payslips: true,
    }).some(({ href }) => href === "/me/year-end");
  expect(hasTab(true, false)).toBe(false);
  expect(hasTab(true, true)).toBe(true);
  expect(hasTab(false, true)).toBe(false);
  expect(hasTab(true, true, true)).toBe(false);
});

describe("使う機能 (10 §4.9)", () => {
  it("勤怠・給与の権限に依存せず有給休暇を表示する", () => {
    const features = { invoicing: true, attendance: false, payroll: false, paidLeave: true };
    expect(itemsInUse(NAV_ITEMS, features).some((item) => item.href === "/leave")).toBe(true);
    expect(
      itemsInUse(MORE_GROUPS, features)
        .find((item) => item.key === "payroll")
        ?.items.map((item) => item.href),
    ).toEqual(["/leave"]);
    expect(
      itemsInUse(NAV_ITEMS, { ...features, paidLeave: false }).some(
        (item) => item.href === "/leave",
      ),
    ).toBe(false);
  });
  it("leaves out only the sections that are off, in the fixed order", () => {
    const nav = (invoicing: boolean, payroll: boolean) =>
      labels(
        itemsInUse(NAV_ITEMS, {
          invoicing,
          payroll,
          attendance: false,
          customers: true,
          contracts: true,
          library: true,
        }),
      );
    expect(nav(true, true)).toEqual(labels(NAV_ITEMS));
    expect(nav(false, true)).toEqual(labels(NAV_ITEMS).filter((label) => label !== "売上・請求"));
    expect(nav(true, false)).toEqual(labels(NAV_ITEMS).filter((label) => label !== "給与"));
    expect(
      labels(itemsInUse(MORE_GROUPS, { invoicing: false, payroll: false, attendance: false })),
    ).toEqual(["経費・支払", "月次・決算"]);
  });

  it("顧客・案件は本人の画面の先頭に置く", () => {
    const user = {
      customers: true,
      hasEmployee: true,
      attendance: true,
      expenseRequests: true,
      payslips: true,
      hasYearEndRequest: false,
      payrollOnly: false,
    };
    expect(selfServiceItems(user)[0]?.href).toBe("/customers");
    expect(selfServiceItems({ ...user, payrollOnly: true }).map((i) => i.href)).toEqual([
      "/me/payslips",
    ]);
    expect(selfServiceItems({ ...user, customers: false }).map((i) => i.href)).not.toContain(
      "/customers",
    );
  });
  it("keeps published payslips and hides 申請 on the person's own screens", () => {
    const own = (expenseRequests: boolean, payslips: boolean, payrollOnly = false) =>
      labels(
        selfServiceItems({
          payrollOnly,
          hasEmployee: true,
          attendance: false,
          hasYearEndRequest: false,
          expenseRequests,
          payslips,
        }),
      );
    expect(own(true, true)).toEqual(["申請", "給与明細", "登録情報"]);
    expect(own(false, true)).toEqual(["給与明細", "登録情報"]);
    expect(own(true, false)).toEqual(["申請", "登録情報"]);
    expect(own(false, true, true)).toEqual(["給与明細"]);
  });
});

it.each([
  [true, true, false, "勤怠・給与", "/attendance"],
  [false, true, false, "給与", "/payroll"],
  [true, false, false, "勤怠", "/attendance"],
  [false, false, false, undefined, undefined],
  [true, true, true, "勤怠・給与", "/attendance"],
  [true, false, true, "勤怠", "/attendance"],
  [false, true, true, "給与・休暇", "/payroll"],
  [false, false, true, "休暇", "/leave"],
] as const)(
  "勤怠 %s 給与 %s 休暇 %s の入口を PC とスマホでそろえる",
  (attendance, payroll, paidLeave, label, href) => {
    const features = { invoicing: true, attendance, payroll, paidLeave };
    const nav = itemsInUse(NAV_ITEMS, features).find((item) => item.key === "payroll");
    const mobile = itemsInUse(MORE_GROUPS, features).find((item) => item.key === "payroll");
    expect(nav?.label).toBe(label);
    expect(nav?.href).toBe(href);
    expect(mobile?.items[0]?.label).toBe(label);
    expect(mobile?.items[0]?.href).toBe(href);
    if (nav) {
      expect(isActiveItem("/attendance/settings", nav)).toBe(attendance);
      expect(isActiveItem("/payroll/annual", nav)).toBe(payroll);
      expect(isActiveItem("/leave/person", nav)).toBe(paidLeave);
      expect(mobile?.items).toHaveLength(1);
      if (paidLeave) expect(mobile?.items[0]?.summary).toContain("休暇");
    }
  },
);

it("本人の勤怠は対象者の先頭にだけ出す", () => {
  const access = {
    payrollOnly: false,
    hasEmployee: true,
    hasYearEndRequest: false,
    expenseRequests: true,
    payslips: true,
    attendance: true,
  };
  expect(selfServiceItems(access)[0]?.href).toBe("/me/attendance");
  expect(labels(selfServiceItems({ ...access, paidLeave: true })).slice(0, 2)).toEqual([
    "勤怠",
    "休暇",
  ]);
  expect(
    selfServiceItems({ ...access, attendance: false, paidLeave: true, hasEmployee: false })[0]
      ?.href,
  ).toBe("/me/leave");
  expect(labels(selfServiceItems({ ...access, paidLeave: false }))).not.toContain("休暇");
  // 従業員に紐づかない承認者も、承認する申請があるあいだは開ける。
  expect(selfServiceItems({ ...access, hasEmployee: false })[0]?.href).toBe("/me/attendance");
  for (const change of [{ attendance: false }, { payrollOnly: true }]) {
    expect(labels(selfServiceItems({ ...access, ...change }))).not.toContain("勤怠");
  }
});

it("帳簿・支払・経費の申請が切でも未払があれば経費・支払を残す", () => {
  const flags = {
    books: false,
    attendance: false,
    payroll: false,
    invoicing: false,
    expenseRequests: false,
    payables: false,
  };
  for (const items of [NAV_ITEMS, MORE_GROUPS]) {
    const visible = (extra: Partial<typeof flags> & { openPayments?: boolean }) =>
      itemsInUse<NavItem | (typeof MORE_GROUPS)[number]>(items, { ...flags, ...extra }).some(
        (item) => item.key === "expenses",
      );
    expect(visible({})).toBe(false);
    expect(visible({ openPayments: true })).toBe(true);
    expect(visible({ payables: true })).toBe(true);
    expect(visible({ expenseRequests: true })).toBe(true);
    expect(visible({ books: true })).toBe(true);
  }
});
