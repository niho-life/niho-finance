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
describe("切替時の未決済取引", () => {
  const debt = posting("assigned", "2026-05-01", 250n, "debit");
  const other = posting("other", "2026-05-01", 125n, "debit", "1250");
  const common = posting("common", "2026-06-01", 800n, "debit");
  const unassigned = {
    ...common,
    lines: common.lines.map((line) => ({ ...line, partnerId: null })),
  };
  const trade: AgingTrade = {
    entryId: "carried",
    title: "請求甲 制作",
    href: "/receivables/manual/demo",
    dueDate: "2026-06-15",
    carried: {
      accountId: debt.lines[0]!.accountId,
      partnerId,
      date: "2026-05-01",
      cutoff: "2026-06-30",
      from: "2026-06-30",
      amount: 600n,
    },
    payments: [{ entryId: "deposit", amount: 300n }],
  };
  const deposit = posting("deposit", "2026-07-02", 300n, "credit");
  const source = { ...BOOK, entries: [debt, other, unassigned, deposit] };
  it("基準日前の内訳を保ち、基準日から同じ科目の取引先別、取引先なしの順に充当する", () => {
    const early = buildAgingReport(source, "receivable", "2026-06-29", [trade]);
    expect(early).toEqual(buildAgingReport(source, "receivable", "2026-06-29", []));
    const cutoff = buildAgingReport(source, "receivable", "2026-06-30", [trade]);
    expect(cutoff).toMatchObject({ total: 1175n, unknown: 575n, overdue: 600n });
    expect(cutoff.rows.find((row) => row.id === partnerId)).toMatchObject({
      total: 725n,
      unknown: 125n,
      unresolved: [{ entryId: "other", amount: 125n }],
    });
    expect(cutoff.rows.find((row) => row.id === null)).toMatchObject({
      total: 450n,
      unknown: 450n,
    });
    const paid = buildAgingReport(source, "receivable", "2026-07-02", [trade]);
    expect(paid).toMatchObject({ total: 875n, unknown: 575n, overdue: 300n });
  });
  it("訂正で不足した残高を取引の科目に負の差額として出す", () => {
    const report = buildAgingReport({ ...source, entries: [debt] }, "receivable", "2026-06-30", [
      trade,
    ]);
    expect(report).toMatchObject({ total: 250n, unknown: -350n, overdue: 600n });
    expect(report.rows[0]?.unresolved).toMatchObject([
      { accountId: debt.lines[0]!.accountId, amount: -350n, href: trade.href },
    ]);
  });
  it("期首の開始残高は基準日の翌日でも充当し、同じ日の新しい取引は充当しない", () => {
    const opening = { ...unassigned, kind: "opening" as const };
    const carried = {
      ...trade.carried!,
      cutoff: "2026-05-31" as const,
      from: "2026-06-01" as const,
    };
    const sale = {
      ...unassigned,
      id: "sale",
      lines: unassigned.lines.map((line) => ({ ...line })),
    };
    const book = { ...source, entries: [opening, sale, deposit] };
    const before = buildAgingReport(book, "receivable", "2026-05-31", [{ ...trade, carried }]);
    expect(before.rows).toEqual([]);
    const report = buildAgingReport(book, "receivable", "2026-06-30", [{ ...trade, carried }]);
    expect(report.rows.find((row) => row.id === partnerId)).toMatchObject({
      total: 600n,
      unknown: 0n,
      unresolved: [],
    });
    expect(report.rows.find((row) => row.id === null)).toMatchObject({
      total: 1000n,
      unresolved: [{ amount: 200n }, { amount: 800n }],
    });
  });
  it("取引先に付いた逆向きの残高を、取引先なしの残高と合わせて充当する", () => {
    const credit = posting("credit", "2026-05-01", 200n, "credit");
    const report = buildAgingReport(
      { ...source, entries: [credit, unassigned] },
      "receivable",
      "2026-06-30",
      [trade],
    );
    expect(report).toMatchObject({ total: 600n, unknown: 0n });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({ id: partnerId, total: 600n, unresolved: [] });
  });
  it("消込の取消で元の残高に戻る", () => {
    const reversal = {
      ...posting("undo", "2026-07-03", 300n, "debit"),
      reversalOfId: deposit.id,
      kind: "reversal" as const,
    };
    const report = buildAgingReport(
      { ...source, entries: [...source.entries, reversal] },
      "receivable",
      "2026-07-03",
      [trade],
    );
    expect(report).toMatchObject({ total: 1175n, unknown: 575n, overdue: 600n });
  });
});
