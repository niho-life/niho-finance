import { describe, expect, it } from "vitest";
import {
  allocateYen,
  buildAllocatedSegmentReport,
  buildSegmentReport,
  buildTrialBalance,
  segmentLabels,
} from "../src";
import { BOOK, FY1_TOTALS, FY1_YEAR } from "./fixtures/book";

describe("buildSegmentReport", () => {
  const report = buildSegmentReport(BOOK, FY1_YEAR);

  it("numbers the segments and ends with the total column", () => {
    expect(report.columns.map((c) => c.label)).toEqual([
      "① プラットフォーム",
      "② 鎌倉",
      "③ 受託",
      "共通",
      "合計",
    ]);
  });

  it("sums revenue, expenses and internal transactions per segment", () => {
    const { platform, kamakura, contract, corporate } = FY1_TOTALS.segments;
    expect(report.profit).toEqual([platform, kamakura, contract, corporate, FY1_TOTALS.netIncome]);
    expect(report.internal).toEqual([-3_000n, 3_000n, 0n, 0n, 0n]);
    expect(report.revenue[4]).toBe(FY1_TOTALS.revenue);
    expect(report.expenses[4]).toBe(FY1_TOTALS.expenses);
    expect(report.bars.map((bar) => bar.value)).toEqual([platform, kamakura, contract, corporate]);
  });

  it("lays out revenue, expenses, internal and the profit", () => {
    expect(report.rows.map((r) => r.kind)).toContain("section");
    const internalRow = report.rows.find((r) => r.accountId === "acc:9000");
    expect(internalRow?.values).toEqual([-3_000n, 3_000n, 0n, 0n, 0n]);
    expect(report.rows[report.rows.length - 1]).toMatchObject({ kind: "total", label: "利益" });
    expect(report.empty).toBe(false);
  });

  it("adds a 未設定 column only when a P&L line has no segment", () => {
    const withUnassigned = buildSegmentReport(
      {
        ...BOOK,
        entries: [
          ...BOOK.entries,
          {
            id: "x",
            fiscalYearId: "fy1",
            no: 99,
            entryDate: "2027-03-20",
            description: "セグメントなし",
            kind: "normal",
            sourceKind: "manual",
            status: "posted",
            reversalOfId: null,
            replacedById: null,
            voidReason: null,
            lines: [
              {
                lineNo: 1,
                side: "debit",
                accountId: "acc:5490",
                subAccountId: null,
                amount: 100n,
                taxCategoryCode: "na",
                taxAmount: 0n,
                segmentId: null,
                partnerId: null,
                description: null,
                memoTagIds: [],
              },
              {
                lineNo: 2,
                side: "credit",
                accountId: "acc:1000",
                subAccountId: "sub:cash",
                amount: 100n,
                taxCategoryCode: "na",
                taxAmount: 0n,
                segmentId: null,
                partnerId: null,
                description: null,
                memoTagIds: [],
              },
            ],
          },
        ],
      },
      FY1_YEAR,
    );
    expect(withUnassigned.columns.map((c) => c.kind)).toEqual([
      "segment",
      "segment",
      "segment",
      "segment",
      "unassigned",
      "total",
    ]);
    expect(withUnassigned.profit[4]).toBe(-100n);
    expect(withUnassigned.profit[5]).toBe(FY1_TOTALS.netIncome - 100n);
  });

  it("labels 共通 without a number", () => {
    const labels = segmentLabels(BOOK.segments);
    expect(labels.get("seg:corporate")).toBe("共通");
    expect(labels.get("seg:contract")).toBe("③ 受託");
  });
});

describe("common segment costs", () => {
  it("splits positive and negative yen by largest remainder and display order", () => {
    expect(allocateYen(2n, [1n, 1n, 1n])).toEqual([1n, 1n, 0n]);
    expect(allocateYen(-10n, [1n, 3n, 2n])).toEqual([-2n, -5n, -3n]);
  });

  it("preserves total profit with either supported allocation mode", () => {
    const base = buildSegmentReport(BOOK, FY1_YEAR);
    for (const mode of ["sales", "fixed"] as const) {
      const report = buildAllocatedSegmentReport(BOOK, FY1_YEAR, mode, {
        "seg:platform": 3333,
        "seg:kamakura": 3333,
        "seg:contract": 3334,
      });
      expect(report.allocation?.error).toBeNull();
      expect(report.rows.find((row) => row.key === "profit:before")?.values).toEqual(base.profit);
      expect(report.profit.at(-1)).toBe(base.profit.at(-1));
      expect(report.profit.slice(0, -1).reduce((result, amount) => result + amount, 0n)).toBe(
        base.profit.at(-1),
      );
      expect(report.bars.map((bar) => bar.value)).toEqual(report.profit.slice(0, -1));
    }
  });

  it("returns the base figures when there is no positive sales or saved ratio", () => {
    const source = { ...BOOK, entries: [] };
    expect(buildAllocatedSegmentReport(source, FY1_YEAR, "sales", null).allocation?.error).toBe(
      "no-sales",
    );
    const fixed = buildAllocatedSegmentReport(BOOK, FY1_YEAR, "fixed", null);
    expect(fixed.allocation?.error).toBe("missing-ratios");
    expect(fixed.profit).toEqual(buildSegmentReport(BOOK, FY1_YEAR).profit);
  });
});

describe("personnel costs by segment", () => {
  it("matches the income statement and counts unassigned payroll", () => {
    const entry = BOOK.entries[0]!;
    const expense = entry.lines.find((line) => line.side === "debit")!;
    const credit = entry.lines.find((line) => line.side === "credit")!;
    const source = {
      ...BOOK,
      entries: [
        ...BOOK.entries,
        {
          ...entry,
          id: "unassigned-payroll",
          fiscalYearId: FY1_YEAR.fiscalYear.id,
          entryDate: "2027-02-27" as const,
          no: 99,
          kind: "normal" as const,
          reversalOfId: null,
          lines: [
            {
              ...expense,
              accountId: "acc:5210",
              amount: 100n,
              segmentId: null,
              subAccountId: null,
            },
            { ...credit, accountId: "acc:1100", amount: 100n, segmentId: null, subAccountId: null },
          ],
        },
      ],
    };
    const report = buildSegmentReport(source, FY1_YEAR);
    const subtotal = report.rows.find((row) => row.key === "subtotal:personnel");
    const income = buildTrialBalance(source, FY1_YEAR).incomeStatement;
    const amount = income.rows
      .filter((row) => row.kind === "account" && ["5200", "5210", "5220"].includes(row.code ?? ""))
      .reduce((total, row) => total + row.value.period, 0n);
    expect(subtotal?.values.at(-1)).toBe(amount);
    expect(
      subtotal?.values[report.columns.findIndex((column) => column.kind === "unassigned")],
    ).toBe(100n);
    const allocated = buildAllocatedSegmentReport(source, FY1_YEAR, "sales", null);
    expect(allocated.rows.find((row) => row.key === "subtotal:personnel")?.values).toEqual(
      subtotal?.values,
    );
  });
});
