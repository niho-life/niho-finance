import { describe, expect, it } from "vitest";
import { buildBusinessOverviewFiling, buildFinancialStatements } from "../../src";
import { BOOK, entry, FY2, withSource } from "./fixture";

describe("法人事業概況説明書", () => {
  it("counts withholding and its corrections without subtracting tax remittances", () => {
    const period = { fy: FY2, date: "2027-06-15" as const, source: "payroll" as const };
    const entries = [
      entry({
        ...period,
        id: "salary",
        no: 1,
        description: "給与",
        lines: [
          { side: "debit", account: "5200", amount: 10_000n },
          { side: "credit", account: "2100", sub: "withholding", amount: 1_000n },
          { side: "credit", account: "1100", sub: "bank", amount: 9_000n },
        ],
      }),
      entry({
        ...period,
        id: "payment",
        no: 2,
        description: "納付",
        lines: [
          { side: "debit", account: "2100", sub: "withholding", amount: 1_000n },
          { side: "credit", account: "1100", sub: "bank", amount: 1_000n },
        ],
      }),
      entry({
        ...period,
        id: "correction",
        no: 3,
        description: "精算",
        lines: [
          { side: "debit", account: "2100", sub: "withholding", amount: 100n },
          { side: "credit", account: "5200", amount: 100n },
        ],
      }),
    ];
    const source = withSource({
      entries,
      subAccounts: [
        ...BOOK.subAccounts,
        {
          id: "sub:withholding",
          accountId: "acc:2100",
          name: "源泉所得税",
          isActive: true,
          sortOrder: 1,
          partnerId: null,
        },
      ],
    });
    const report = buildFinancialStatements(source, FY2.id);
    const overview = buildBusinessOverviewFiling(source, report, 1, new Set(["payment"]));
    expect(overview.rows.find((row) => row.label === "2027-06 源泉徴収税額（円）")?.value).toBe(
      900n,
    );
  });
});
