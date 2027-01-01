/** 飲食料品の税率 1% (docs/design/02-accounting-rules.md §3). */
import { describe, expect, it } from "vitest";
import {
  BOOK_ONLY_PURCHASES,
  copiedDocumentLines,
  differsOnlyInFoodRate,
  entryTemplateOn,
  EXPENSE_TAX_RATES,
  expenseTaxRateOn,
  isFoodTaxCategory,
  isReducedTaxCategory,
  moveTemplateRows,
  offersTaxCategory,
  payableDefaults,
  payableTaxCategoryCode,
  purchaseTaxCategoryOfRate,
  resolveTaxRule,
  STANDARD_TAX_RATE_RULES,
  TAX_CATEGORIES,
  taxCategoryCodeOn,
  type CalendarDate,
  type EntryTemplateBody,
  type TaxCategoryOnInput,
} from "../src";

describe("taxCategoryCodeOn", () => {
  type Case = [string, string, TaxCategoryOnInput, string];
  const before = "2027-03-31";
  const first = "2027-04-01";
  const last = "2029-03-31";
  const after = "2029-04-01";

  it.each<Case>([
    ["an 8% default before the period", "purchase_8r", { date: before, origin: "default" }, "8r"],
    ["an 8% default on the first day", "purchase_8r", { date: first, origin: "default" }, "1r"],
    ["an 8% default on the last day", "purchase_8r", { date: last, origin: "default" }, "1r"],
    ["an 8% default after the period", "purchase_8r", { date: after, origin: "default" }, "8r"],
    ["a 1% default before the period", "purchase_1r", { date: before, origin: "default" }, "8r"],
    ["a 1% default inside the period", "purchase_1r", { date: first, origin: "default" }, "1r"],
    ["a 1% default after the period", "purchase_1r", { date: after, origin: "default" }, "8r"],
    ["8% of an entry before the period", "purchase_8r", { date: first, origin: before }, "1r"],
    ["8% of an entry inside the period", "purchase_8r", { date: last, origin: first }, "8r"],
    ["1% of an entry inside the period", "purchase_1r", { date: after, origin: last }, "8r"],
    [
      "a newspaper subscription",
      "purchase_8r",
      { date: first, origin: "default", accountCode: "5420" },
      "8r",
    ],
    [
      "another account",
      "purchase_8r",
      { date: first, origin: "default", accountCode: "5330" },
      "1r",
    ],
    [
      "8% written on the evidence",
      "purchase_8r",
      { date: first, origin: "default", evidenceRate: 8 },
      "8r",
    ],
    [
      "8% written on the evidence against a 1% default",
      "purchase_1r",
      { date: first, origin: "default", evidenceRate: 8 },
      "8r",
    ],
    [
      "1% written on the evidence against an 8% entry inside the period",
      "purchase_8r",
      { date: last, origin: first, evidenceRate: 1 },
      "1r",
    ],
    [
      "1% written on the evidence before the period",
      "purchase_1r",
      { date: before, origin: "default", evidenceRate: 1 },
      "8r",
    ],
    [
      "1% written on the evidence after the period",
      "purchase_1r",
      { date: after, origin: "default", evidenceRate: 1 },
      "1r",
    ],
    ["a saved 8% (定期取引)", "purchase_8r", { date: first, origin: "saved" }, "8r"],
    ["a saved 1% before the period", "purchase_1r", { date: before, origin: "saved" }, "8r"],
    ["a saved 1% inside the period", "purchase_1r", { date: first, origin: "saved" }, "1r"],
    ["a saved 1% after the period", "purchase_1r", { date: after, origin: "saved" }, "8r"],
    ["a date being typed", "purchase_8r", { date: "2027-04", origin: "default" }, "8r"],
  ])("%s", (_name, code, input, expected) => {
    expect(taxCategoryCodeOn(code, input)).toBe(`purchase_${expected}`);
  });

  it("keeps インボイスなし, the reason of 帳簿のみ特例 and the direction", () => {
    const pairs = [
      ["sales_8r", "sales_1r"],
      ["purchase_8r_ni", "purchase_1r_ni"],
      ["purchase_8r_books_small", "purchase_1r_books_small"],
      ["purchase_8r_books_vending", "purchase_1r_books_vending"],
    ] as const;
    for (const [reduced, food] of pairs) {
      expect(taxCategoryCodeOn(reduced, { date: first, origin: "default" })).toBe(food);
      expect(taxCategoryCodeOn(food, { date: before, origin: "default" })).toBe(reduced);
    }
    // Food and drink have no 公共交通機関: nothing to read it as.
    for (const code of ["purchase_8r_books_public_transport", "purchase_10", "sales_out", "na"]) {
      expect(taxCategoryCodeOn(code, { date: first, origin: "default" })).toBe(code);
    }
    expect(taxCategoryCodeOn(null, { date: first, origin: "default" })).toBeNull();
  });

  it("offers 1% from its first day, and where there is no date or it is the chosen value", () => {
    expect(offersTaxCategory("purchase_1r", before)).toBe(false);
    expect(offersTaxCategory("purchase_1r_books_small", before)).toBe(false);
    expect(offersTaxCategory("purchase_1r", before, "purchase_1r")).toBe(true);
    for (const date of [first, last, after, "", null]) {
      expect(offersTaxCategory("purchase_1r", date)).toBe(true);
    }
    expect(offersTaxCategory("purchase_8r", before)).toBe(true);
  });

  it("tells a difference of the food rate from another one", () => {
    expect(differsOnlyInFoodRate("purchase_8r", "purchase_1r")).toBe(true);
    expect(differsOnlyInFoodRate("sales_1r", "sales_8r")).toBe(true);
    for (const other of ["purchase_8r", "purchase_1r_ni", "sales_1r", "purchase_10"])
      expect(differsOnlyInFoodRate("purchase_8r", other)).toBe(false);
  });

  it("reads the rate of a claim and of a document", () => {
    expect(EXPENSE_TAX_RATES).toEqual(["10", "8", "1"]);
    const food = { taxCategoryCode: "purchase_8r", accountCode: "5330" };
    expect(expenseTaxRateOn(food, before)).toBe("8");
    expect(expenseTaxRateOn(food, first)).toBe("1");
    expect(expenseTaxRateOn({ ...food, accountCode: "5420" }, first)).toBe("8");
    expect(expenseTaxRateOn({ taxCategoryCode: "purchase_out" }, first)).toBe("none");
    expect([10, 8, 1, 5, undefined].map(purchaseTaxCategoryOfRate)).toEqual([
      "purchase_10",
      "purchase_8r",
      "purchase_1r",
      null,
      null,
    ]);
    expect(payableTaxCategoryCode("purchase_1r", false)).toBe("purchase_1r_ni");
  });

  it("knows every code of the two rates", () => {
    const codes = (test: (code: string) => boolean) =>
      TAX_CATEGORIES.filter((category) => test(category.code)).map((category) => category.code);
    expect(codes(isFoodTaxCategory)).toEqual([
      "sales_1r",
      "purchase_1r",
      "purchase_1r_ni",
      "purchase_1r_books_small",
      "purchase_1r_books_vending",
    ]);
    expect(codes(isReducedTaxCategory)).toEqual([
      "sales_8r",
      "purchase_8r",
      "purchase_8r_ni",
      ...BOOK_ONLY_PURCHASES.filter((row) => row.ratePercent === 8).map((row) => row.code),
    ]);
    const rates = (code: string) => resolveTaxRule(code, first, STANDARD_TAX_RATE_RULES);
    for (const code of codes(isFoodTaxCategory)) expect(rates(code)?.ratePercent, code).toBe(1);
    for (const code of codes(isReducedTaxCategory)) expect(rates(code)?.ratePercent, code).toBe(8);
  });
});

describe("templates and payables on a date", () => {
  const body: EntryTemplateBody = {
    description: "架空の差し入れ",
    accountingMethod: "tax_inclusive",
    entryDate: "2027-02-10",
    lines: [
      {
        side: "debit",
        accountId: "food",
        subAccountId: null,
        taxCategoryCode: "purchase_8r",
        partnerId: null,
        segmentId: null,
        description: null,
        amount: "1080",
        taxAmount: "80",
      },
      {
        side: "credit",
        accountId: "cash",
        subAccountId: null,
        taxCategoryCode: "na",
        partnerId: null,
        segmentId: null,
        description: null,
        amount: "1080",
        taxAmount: "0",
      },
    ],
  };
  const context = (accountingMethod: "tax_inclusive" | "tax_exclusive", code = "5330") => ({
    fiscalYears: [
      {
        startDate: "2026-11-02" as CalendarDate,
        endDate: "2029-10-31" as CalendarDate,
        accountingMethod,
      },
    ],
    accounts: [
      { id: "food", code },
      { id: "cash", code: "1000" },
    ],
    taxRules: STANDARD_TAX_RATE_RULES,
  });
  const taxes = (lines: readonly { taxCategoryCode: string }[]) =>
    lines.map((line) => line.taxCategoryCode);

  it("reads a template of an earlier entry at 1%, without the tax saved at 8%", () => {
    expect(entryTemplateOn(body, context("tax_inclusive"), "2027-03-31")).toEqual(body);
    const inclusive = entryTemplateOn(body, context("tax_inclusive"), "2027-04-01").lines;
    expect(taxes(inclusive)).toEqual(["purchase_1r", "na"]);
    expect(inclusive[0]).toMatchObject({ amount: "1080", taxAmount: null });
    // Net amounts of a tax-exclusive year do not fit the other rate.
    const net = { ...body, accountingMethod: "tax_exclusive" as const };
    expect(entryTemplateOn(net, context("tax_exclusive"), "2027-04-01").lines[0]).toMatchObject({
      taxCategoryCode: "purchase_1r",
      amount: null,
    });
    const newspaper = entryTemplateOn(body, context("tax_inclusive", "5420"), "2027-04-01");
    expect(taxes(newspaper.lines)).toEqual(["purchase_8r", "na"]);
    const later = { ...body, entryDate: "2027-04-10" as CalendarDate };
    expect(entryTemplateOn(later, context("tax_inclusive"), "2027-05-01").lines[0]).toMatchObject({
      taxCategoryCode: "purchase_8r",
      taxAmount: "80",
    });
  });

  it("keeps a row's tax chosen by hand when the date moves", () => {
    const rows = body.lines.map((line) => ({ ...line, amount: line.amount ?? "" }));
    const move = (taxChosen: boolean) =>
      taxes(
        moveTemplateRows(
          rows.map((row) => ({ ...row, taxChosen })),
          body,
          "2027-04-01",
          context("tax_inclusive"),
        ),
      );
    expect(move(false)).toEqual(["purchase_1r", "na"]);
    expect(move(true)).toEqual(["purchase_8r", "na"]);
  });

  it("starts a payable with the rate of its date, unless the document says 8%", () => {
    const tax = (invoiceDate: CalendarDate, evidenceRate: number | null = null, code = "5330") =>
      payableDefaults({
        partner: null,
        account: {
          id: "food",
          code,
          defaultTaxCategoryCode: "purchase_8r",
          defaultSegmentId: null,
        },
        fallbackSegmentId: null,
        documentRegistrationNumber: null,
        evidenceRate,
        invoiceDate,
      }).taxCategoryCode;
    expect(tax("2027-03-31")).toBe("purchase_8r_ni");
    expect(tax("2027-04-01")).toBe("purchase_1r_ni");
    expect(tax("2027-04-01", 8)).toBe("purchase_8r_ni");
    expect(tax("2027-04-01", null, "5420")).toBe("purchase_8r_ni");
  });
});

describe("copiedDocumentLines", () => {
  const codes = (
    to: { issueDate: string; revenueDate?: string },
    from: { issueDate: string; revenueDate?: string },
    lines: [date: string, code: string][],
  ) =>
    copiedDocumentLines(
      lines.map(([date, taxCategoryCode]) => ({ date, taxCategoryCode })),
      { to, from },
    ).map((line) => line.taxCategoryCode);
  const march = { issueDate: "2027-03-20" };
  const april = { issueDate: "2027-04-05" };

  it("reads the 8% of a quote of March as 1% in an invoice of April, except a line of March", () => {
    expect(
      codes(april, march, [
        ["", "sales_8r"],
        ["2027-03-31", "sales_8r"],
        ["", "sales_10"],
        ["", ""],
      ]),
    ).toEqual(["sales_1r", "sales_8r", "sales_10", ""]);
  });

  it("takes 計上日 before 発行日 on both sides", () => {
    expect(codes({ ...april, revenueDate: "2027-03-31" }, march, [["", "sales_8r"]])).toEqual([
      "sales_8r",
    ]);
    expect(codes(april, { ...april, revenueDate: "2027-03-31" }, [["", "sales_8r"]])).toEqual([
      "sales_1r",
    ]);
  });

  it("keeps the 8% of a document of April, and reads 1% as 8% after the period", () => {
    expect(codes({ issueDate: "2027-05-01" }, april, [["", "sales_8r"]])).toEqual(["sales_8r"]);
    expect(codes({ issueDate: "2029-04-01" }, april, [["", "sales_1r"]])).toEqual(["sales_8r"]);
  });
});
