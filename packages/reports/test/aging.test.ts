import { describe, expect, it } from "vitest";
import { buildAgingReport, type AgingTrade, type ReportEntry, type ReportLine } from "../src";
import { BOOK } from "./fixtures/book";

const partnerId = BOOK.partners[0]!.id;

function posting(
  id: string,
  date: ReportEntry["entryDate"],
  amount: bigint,
  side: ReportLine["side"],
  code = "1200",
): ReportEntry {
  const account = BOOK.accounts.find((row) => row.code === code)!;
  const offset = BOOK.accounts.find((row) => row.code === "1100")!;
  const debt = {
    lineNo: 1,
    accountId: account.id,
    partnerId,
    side,
    amount,
    subAccountId: null,
    taxCategoryCode: "na",
    taxAmount: 0n,
    segmentId: null,
    description: null,
    memoTagIds: [],
  };
  return {
    id,
    entryDate: date,
    description: `架空の取引 ${id}`,
    kind: "normal",
    no: 1,
    sourceKind: "manual",
    status: "posted",
    fiscalYearId: "fy1",
    reversalOfId: null,
    replacedById: null,
    voidReason: null,
    lines: [
      debt,
      { ...debt, lineNo: 2, accountId: offset.id, side: side === "debit" ? "credit" : "debit" },
    ],
  };
}

describe("counterparty aging", () => {
  it("uses payment and reversal dates and reconciles a partial balance and an unlinked posting", () => {
    const invoice = posting("invoice", "2026-11-05", 1000n, "debit");
    const deposit = {
      ...posting("deposit", "2027-02-04", 300n, "credit"),
      status: "voided" as const,
    };
    const reversal = {
      ...posting("undo", "2027-02-26", 300n, "debit"),
      reversalOfId: deposit.id,
      kind: "reversal" as const,
    };
    const extra = posting("extra", "2026-11-09", 125n, "debit", "1250");
    const source = { ...BOOK, entries: [invoice, deposit, reversal, extra] };
    const trades: AgingTrade[] = [
      {
        entryId: invoice.id,
        title: "架空の請求書",
        href: "/sales/invoices/demo",
        dueDate: "2026-11-10",
        payments: [{ entryId: deposit.id }],
      },
    ];
    const early = buildAgingReport(source, "receivable", "2026-11-10", trades);
    expect(early.rows[0]).toMatchObject({
      total: 1125n,
      unknown: 125n,
      buckets: [1000n, 0n, 0n, 0n, 0n],
    });
    const partial = buildAgingReport(source, "receivable", "2027-02-12", trades);
    expect(partial.rows[0]).toMatchObject({
      total: 825n,
      unknown: 125n,
      buckets: [0n, 0n, 0n, 0n, 700n],
      lastPayment: "2027-02-04",
    });
    expect(partial.rows[0]?.unresolved.map(({ entryId }) => entryId)).toEqual(["extra"]);
    const restored = buildAgingReport(source, "receivable", "2027-02-26", trades);
    expect(restored).toMatchObject({ total: 1125n, unknown: 125n, oldest: 1000n });
  });

  it("reports payables on the credit side and retains negative differences", () => {
    const accrual = posting("debt", "2026-12-01", 500n, "credit", "2000");
    const overpayment = posting("extra", "2026-12-05", 125n, "debit", "2000");
    const source = { ...BOOK, entries: [accrual, overpayment] };
    const report = buildAgingReport(source, "payable", "2026-12-10", [
      {
        entryId: accrual.id,
        title: "架空の仕入",
        dueDate: "2026-12-01",
        href: "/payables/demo",
        payments: [],
      },
    ]);
    expect(report).toMatchObject({ total: 375n, unknown: -125n, overdue: 500n, oldest: 0n });
    expect(report.rows[0]?.buckets).toEqual([0n, 500n, 0n, 0n, 0n]);
  });
});
