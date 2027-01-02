// @vitest-environment jsdom
// Requires features: books
import { ReceiptsPdf } from "../app/(app)/reports/_pdf/receipts";
import { renderPdf } from "../lib/pdf/render";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { hasReceipts } from "@niho-finance/reports";
import { BOOK, FY1_YEAR } from "../../../packages/reports/test/fixtures/book";
import { ReportTabs } from "../app/(app)/reports/_components/report-tabs";
import { ReceiptsTable } from "../app/(app)/reports/_components/receipts-table";
import { receiptsCsvRows } from "../app/(app)/reports/_lib/csv-rows";
import { loadReceipts } from "../app/(app)/reports/_lib/receipts";
import { formatAmountDisplay } from "../lib/format";
import { canonicalNavigationRewrite } from "../lib/navigation-routes";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock(import("@niho-finance/db"), async (original) => ({
  ...(await original()),
  loadReceiptPending: () => Promise.resolve([{ walletId: "w:stripe", pendingCount: 3 }]),
}));

it("shows the third funds tab on both layouts only with a payment wallet", () => {
  for (const wallets of [BOOK.wallets, []]) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <ReportTabs
        current="cash"
        showSegments={false}
        showReceipts={hasReceipts({ ...BOOK, wallets }, FY1_YEAR.fiscalYear)}
        period={FY1_YEAR}
      />,
    );
    for (const selector of ["option", "a"]) {
      const labels = [...host.querySelectorAll(selector)].map((el) => el.textContent);
      expect(labels.includes("受け取り方")).toBe(wallets.length > 0);
      if (wallets.length) expect(labels.indexOf("受け取り方")).toBe(labels.indexOf("資金繰り") + 1);
    }
  }
  expect(
    canonicalNavigationRewrite(new URL("https://example.invalid/books?tab=reports&report=receipts"))
      ?.pathname,
  ).toBe("/reports/receipts");
});

it("uses the same amounts, prior values and pending labels in the table and CSV", async () => {
  const period = {
    ...FY1_YEAR,
    preset: "custom" as const,
    from: "2027-01-01" as const,
    to: "2027-03-01" as const,
  };
  const view = await loadReceipts(
    {} as Parameters<typeof loadReceipts>[0],
    BOOK,
    period,
    period.to,
    true,
  );
  const pdf = await renderPdf(
    <ReceiptsPdf
      view={view}
      header={{ company: "架空商会", periodLabel: "2027/01/01 – 2027/03/01" }}
    />,
  );
  expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
  const csv = receiptsCsvRows(view);
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<ReceiptsTable view={view} />);
  const rows = host.querySelectorAll('[role="row"]');
  expect(rows.length).toBe(csv.length - 1);
  expect(host.textContent).toContain("未確認");
  expect(host.textContent).toContain("未処理 3 件");
  expect(host.querySelector('a[href*="wallet="]')?.getAttribute("href")).toContain(
    "from=2027-01-01",
  );
  for (const [index, row] of [...rows].entries()) {
    if (!index) continue;
    for (const value of csv[index]!) {
      expect(row.textContent).toContain(
        typeof value === "bigint" ? formatAmountDisplay(value) : String(value),
      );
    }
  }
  expect(
    (
      await loadReceipts(
        {} as Parameters<typeof loadReceipts>[0],
        { ...BOOK, wallets: [] },
        period,
        period.to,
        true,
      )
    ).rows,
  ).toEqual([]);
});

it("links the invoice row to the ledger only when no payment wallet shares the account", async () => {
  const receivable = BOOK.accounts.find((a) => a.code === "1200")!.id;
  const load = (wallets: typeof BOOK.wallets, entries = BOOK.entries) =>
    loadReceipts(
      {} as Parameters<typeof loadReceipts>[0],
      { ...BOOK, wallets, entries },
      FY1_YEAR,
      FY1_YEAR.to,
      false,
    );
  const href = async (view: ReturnType<typeof load>) =>
    (await view).rows.find((row) => row.key === "請求書")!.href;
  expect(await href(load(BOOK.wallets))).toContain("account=");
  const sub = "sub:terminal";
  const sale = BOOK.entries.find((e) => e.lines.some((l) => l.accountId === receivable))!;
  const shared = BOOK.wallets.map((w) =>
    w.id === "w:stripe" ? { ...w, accountId: receivable, subAccountId: sub } : w,
  );
  const terminal = {
    ...sale,
    id: "terminal",
    no: 9999,
    lines: sale.lines.map((l) => (l.accountId === receivable ? { ...l, subAccountId: sub } : l)),
  };
  expect(await href(load(shared, [...BOOK.entries, terminal]))).toBeUndefined();
});
