import { DEFAULT_LOCAL_TAX } from "@niho-finance/ledger";
import { describe, expect, it } from "vitest";
import {
  buildCorporateFiling,
  buildFilingChecks,
  buildFinancialStatements,
  compareFilingValues,
  filingReceipts,
  filingTaskGroups,
  type CorporateFilingInputs,
} from "../../src";
import { BOOK, FY1, FY2, withSource } from "./fixture";

describe("申告の手順", () => {
  it("特別区の会社には市町村の申告と受信通知を求めない", () => {
    const keys = (municipality: boolean) => {
      const scope = { municipality, consumption: false };
      return [
        ...filingTaskGroups(scope).flatMap((group) => group.tasks.map((task) => task.key)),
        ...filingReceipts(scope).map((receipt) => `${receipt.key} receipt`),
      ];
    };
    expect(keys(false)).not.toContain("local-municipality");
    expect(keys(false)).not.toContain("municipality receipt");
    expect(keys(true)).toEqual(
      expect.arrayContaining(["local-municipality", "municipality receipt"]),
    );
  });
});

describe("申告前の検算", () => {
  it("matches all sources in a closed-out fictional period and flags a moved amount", () => {
    const source = withSource({
      entries: [],
      company: { ...BOOK.company, address: "架空町", localTax: DEFAULT_LOCAL_TAX },
    });
    const statements = buildFinancialStatements(source, FY1.id);
    const inputs: CorporateFilingInputs = {
      confirmedAdjustments: true,
      confirmedMeals: true,
      taxPayments: [],
    };
    const corporate = buildCorporateFiling(source, statements, [], inputs, null, [])!;
    const args = {
      source,
      statements,
      corporate,
      inputs,
      previousInput: null,
      previousCorporate: null,
      consumption: null,
    };
    const checks = buildFilingChecks(args);
    expect(checks.checks.filter((item) => item.status !== "match")).toEqual([]);
    expect(checks.ready).toBe(true);
    const first = corporate.sections.find((section) => section.id === "schedule-1")!;
    const income = first.rows.find((row) => row.field === "1")!;
    income.value = 100n;
    expect(buildFilingChecks(args)).toMatchObject({
      ready: false,
      checks: [
        { key: "income", status: "mismatch" },
        ...checks.checks.filter((row) => row.key !== "income"),
      ],
    });
  });

  it("does not count a missing value as agreement with zero", () => {
    expect(
      compareFilingValues(
        "n",
        "未払",
        [
          { name: "帳簿", value: 0n },
          { name: "別表", value: null },
        ],
        "#",
      ),
    ).toMatchObject({ status: "pending" });
  });

  it("checks confirmed opening losses when the preceding return is unavailable", () => {
    const source = withSource({ entries: [] });
    const statements = buildFinancialStatements(source, FY2.id);
    const inputs: CorporateFilingInputs = {
      confirmedAdjustments: true,
      confirmedMeals: true,
      taxPayments: [],
      priorLosses: [],
    };
    const corporate = buildCorporateFiling(source, statements, [], inputs, null, [])!;
    const result = buildFilingChecks({
      source,
      statements,
      corporate,
      inputs,
      previousInput: null,
      previousCorporate: null,
      consumption: null,
    });
    expect(result.checks.find((check) => check.key === "loss")).toMatchObject({
      status: "match",
      values: [{ value: 0n }, { name: "確認済みの初期明細", value: 0n }],
    });
  });
});
