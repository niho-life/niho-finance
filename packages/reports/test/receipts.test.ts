import { expect, it } from "vitest";
import {
  buildReceiptsReport,
  buildGeneralLedger,
  buildTrialBalance,
  hasReceipts,
  receiptPeriods,
  resolveReportPeriod,
  type ReportEntry,
  type ReportLine,
  type ReportPeriod,
  type ReportSource,
} from "../src";
import { BOOK, FY1, FY1_YEAR, FY2 } from "./fixtures/book";

function entry(
  no: number,
  lines: [string, bigint][],
  extra: Partial<ReportEntry> = {},
): ReportEntry {
  return {
    id: String(no),
    no,
    entryDate: "2027-01-05",
    fiscalYearId: FY1.id,
    description: "",
    kind: "normal",
    sourceKind: "manual",
    status: "posted",
    reversalOfId: null,
    replacedById: null,
    voidReason: null,
    lines: lines.map(([key, value], i): ReportLine => {
      const [code, sub] = key.split("/");
      return {
        lineNo: i + 1,
        accountId: "acc:" + code,
        subAccountId: sub ? "sub:" + sub : null,
        side: value > 0n ? "debit" : "credit",
        amount: value > 0n ? value : -value,
        taxCategoryCode: "na",
        taxAmount: 0n,
        segmentId: null,
        partnerId: null,
        description: null,
        memoTagIds: [],
      };
    }),
    ...extra,
  };
}

function verify(source: ReportSource, period: ReportPeriod = FY1_YEAR) {
  const report = buildReceiptsReport(source, period);
  const sales =
    buildTrialBalance(source, period).incomeStatement.rows.find((r) => r.group === "sales")?.value
      .period ?? 0n;
  expect(report.netSales).toBe(sales);
  expect(report.total.sales - report.total.refunds).toBe(sales + report.salesTax);
  expect(report.total.transfer).toBe(0n);
  for (const r of [...report.rows, report.total]) {
    expect(r.opening + r.sales - r.refunds + r.transfer - r.fees - r.deposits + r.other).toBe(
      r.closing,
    );
    if (r.accountId) {
      const ledger = buildGeneralLedger(source, period, {
        accountId: r.accountId,
        subAccountId: r.wallet?.subAccountId,
      });
      expect(r.opening).toBe(ledger.opening);
      expect(r.closing).toBe(ledger.closing);
    }
  }
  return report;
}

it("matches an other wallet on a liability account and keeps tax-only entries out of sales", () => {
  const source = {
    ...BOOK,
    wallets: BOOK.wallets.map((w) => (w.id === "w:card" ? { ...w, kind: "other" as const } : w)),
    entries: [
      entry(1, [
        ["2100/card", -700n],
        ["5400", 700n],
      ]),
      entry(2, [
        ["2100/card", 100n],
        ["2310", -100n],
      ]),
    ],
  };
  const report = verify(source);
  expect(report.rows[0]).toMatchObject({ closing: 600n, fees: 700n, sales: 0n, other: 1300n });
  expect(report.salesTax).toBe(0n);
});

it("splits the receivable account between invoices and a payment wallet on its sub-account", () => {
  const source = {
    ...BOOK,
    wallets: BOOK.wallets.map((w) =>
      w.id === "w:stripe"
        ? { ...w, kind: "other" as const, accountId: "acc:1200", subAccountId: "sub:terminal" }
        : w,
    ),
    entries: [
      entry(1, [
        ["1200", 100n],
        ["4010", -100n],
      ]),
      entry(2, [
        ["1200/terminal", 200n],
        ["4010", -200n],
      ]),
    ],
  };
  const report = buildReceiptsReport(source, FY1_YEAR);
  const closing = (accountId: string, subAccountId?: string) =>
    buildGeneralLedger(source, FY1_YEAR, { accountId, subAccountId }).closing;
  const [invoice, terminal] = report.rows;
  expect(invoice).toMatchObject({ label: "請求書", sales: 100n, closing: 100n });
  expect(terminal).toMatchObject({ sales: 200n, closing: closing("acc:1200", "sub:terminal") });
  expect(invoice!.closing + terminal!.closing).toBe(closing("acc:1200"));
});

it.each(["exclusive", "inclusive", "exempt"])(
  "reconciles %s sales, tax, fees and refunds",
  (method) => {
    const tax = method === "exclusive";
    const year = {
      ...FY1,
      consumptionTax: method === "exempt" ? ("exempt" as const) : ("general" as const),
      accountingMethod: tax ? ("tax_exclusive" as const) : ("tax_inclusive" as const),
    };
    const source = {
      ...BOOK,
      fiscalYears: [year],
      entries: [
        entry(
          1,
          tax
            ? [
                ["1150/stripe", 1067n],
                ["5400", 30n],
                ["1400", 3n],
                ["4010", -1000n],
                ["2310", -100n],
              ]
            : [
                ["1150/stripe", 1067n],
                ["5400", 33n],
                ["4010", -1100n],
              ],
        ),
        entry(
          2,
          tax
            ? [
                ["1150/stripe", -110n],
                ["4010", 100n],
                ["2310", 10n],
              ]
            : [
                ["1150/stripe", -110n],
                ["4010", 110n],
              ],
        ),
        entry(3, [
          ["1100/bank", 957n],
          ["1150/stripe", -957n],
        ]),
      ],
    };
    const report = verify(source, { ...FY1_YEAR, fiscalYear: year });
    expect(report.salesTax).toBe(tax ? 90n : 0n);
    expect(report.rows[0]).toMatchObject({
      sales: 1100n,
      refunds: 110n,
      fees: 33n,
      deposits: 957n,
      closing: 0n,
      unconfirmed: false,
    });
    expect(report.hasTransfer).toBe(false);
  },
);

it("keeps split payouts, card collections, invoice fees, cancellations and ambiguous sales separate", () => {
  const source = {
    ...BOOK,
    entries: [
      entry(1, [
        ["1150/stripe", 2000n],
        ["4010", -2000n],
      ]),
      entry(2, [
        ["1100/bank", 1920n],
        ["5400", 80n],
        ["1150/stripe", -2000n],
      ]),
      entry(3, [
        ["1200/ar-design", 3000n],
        ["4040", -3000n],
      ]),
      entry(4, [
        ["1150/stripe", 1000n],
        ["1200/ar-design", -1000n],
      ]),
      entry(5, [
        ["1100/bank", 1960n],
        ["5400", 40n],
        ["1200/ar-design", -2000n],
      ]),
      entry(6, [
        ["2200", 500n],
        ["4020", -500n],
      ]),
      entry(7, [
        ["1150/stripe", 50n],
        ["1150/stripe2", 70n],
        ["4010", -120n],
      ]),
      entry(
        8,
        [
          ["1000/cash", 90n],
          ["4010", -90n],
        ],
        { status: "voided" },
      ),
      entry(
        9,
        [
          ["1000/cash", -90n],
          ["4010", 90n],
        ],
        { kind: "reversal", reversalOfId: "8" },
      ),
      entry(
        10,
        [
          ["4010", 2000n],
          ["3200", -2000n],
        ],
        { kind: "closing", status: "voided" },
      ),
      entry(
        11,
        [
          ["4010", -2000n],
          ["3200", 2000n],
        ],
        { kind: "reversal", reversalOfId: "10" },
      ),
      entry(12, [
        ["1200", -100n],
        ["1150/stripe", 100n],
        ["1150/stripe2", 80n],
        ["4020", -80n],
      ]),
    ],
  };
  const report = verify(source);
  expect(report.rows).toMatchObject([
    { label: "請求書", sales: 3000n, transfer: -1000n, fees: 40n, deposits: 1960n, other: -100n },
    { sales: 2000n, fees: 80n, transfer: 1000n, other: 150n },
    { sales: 0n, other: 150n, unconfirmed: false },
    { label: "銀行・現金", sales: 90n, refunds: 90n },
    { label: "その他", sales: 700n, other: -700n },
  ]);
  expect(report.hasTransfer).toBe(true);
  const pending = buildReceiptsReport(source, FY1_YEAR, [
    { walletId: "w:stripe", pendingCount: 3 },
  ]);
  expect(pending.rows[1]).toMatchObject({ unconfirmed: true, pendingCount: 3 });
  expect(pending.total).toMatchObject({ fees: 120n, unconfirmed: true });
  expect(pending.confirmedFees).toBe(40n);
});

it("carries opening balances and distinguishes unconfirmed fees from zero", () => {
  const source = {
    ...BOOK,
    company: { ...BOOK.company, foundedOn: "2020-01-01" as const },
    entries: [
      entry(
        1,
        [
          ["1150/stripe", 500n],
          ["1200", 100n],
          ["3200", -600n],
        ],
        { kind: "opening", entryDate: FY1.startDate },
      ),
      entry(
        2,
        [
          ["1150/stripe2", 1000n],
          ["4010", -1000n],
        ],
        { entryDate: FY2.startDate, fiscalYearId: FY2.id },
      ),
      entry(
        3,
        [
          ["1100/bank", 500n],
          ["1150/stripe", -500n],
        ],
        { entryDate: FY2.startDate, fiscalYearId: FY2.id },
      ),
    ],
  };
  expect(verify(source).rows[1]).toMatchObject({ opening: 500n, sales: 0n });
  const next = verify(source, {
    ...FY1_YEAR,
    fiscalYear: FY2,
    from: FY2.startDate,
    to: FY2.endDate,
  });
  expect(next.rows[1]).toMatchObject({ opening: 500n, fees: 0n, unconfirmed: false });
  expect(next.rows[2]).toMatchObject({ fees: 0n, unconfirmed: true });
  expect(buildReceiptsReport(source, { from: FY1.endDate, to: FY2.startDate }).total.closing).toBe(
    1100n,
  );
  expect(hasReceipts({ ...source, wallets: [] }, FY1)).toBe(false);
  expect(hasReceipts({ ...source, entries: source.entries.slice(0, 1) }, FY2)).toBe(true);
  expect(hasReceipts({ ...source, entries: [] }, FY2)).toBe(false);
});

it("uses the previous month end, equal days and the prior fiscal year only within the book", () => {
  const previous = (preset: ReportPeriod["preset"], today: ReportEntry["entryDate"]) =>
    receiptPeriods(BOOK, resolveReportPeriod({ period: preset }, BOOK.fiscalYears, today)!, today)
      .previous;
  expect(previous("month", "2027-03-31")).toEqual({ from: "2027-02-01", to: "2027-02-28" });
  expect(previous("month", "2027-04-15")).toEqual({ from: "2027-03-01", to: "2027-03-15" });
  expect(previous("last-month", "2027-05-01")).toEqual({ from: "2027-03-02", to: "2027-03-31" });
  expect(previous("year", "2027-04-01")).toBeNull();
  expect(previous("month", "2026-11-02")).toBeNull();
  expect(
    receiptPeriods(
      BOOK,
      { ...FY1_YEAR, preset: "custom", from: "2027-01-01", to: "2027-01-03" },
      "2027-01-03",
    ).previous,
  ).toEqual({ from: "2026-12-29", to: "2026-12-31" });
});
