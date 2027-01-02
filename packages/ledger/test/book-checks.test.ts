import { expect, it } from "vitest";
import { findBookChecks, type BookCheckLine } from "../src";

const from = "2031-03-01";
const to = "2031-03-31";
function line(id: string, overrides: Partial<BookCheckLine> = {}): BookCheckLine {
  return {
    id,
    entryId: id,
    kind: "normal",
    inForce: true,
    date: from,
    description: "架空の取引",
    side: "debit",
    amount: 100_000n,
    cash: false,
    accountId: "supplies",
    accountCode: "5330",
    accountName: "消耗品費",
    subAccountId: null,
    subAccountName: null,
    partnerId: null,
    tax: "purchase_10",
    defaultTax: "purchase_10",
    ...overrides,
  };
}

it("finds negative closing cash by account without flagging a zero balance", () => {
  const cash = { cash: true, accountCode: "1000", accountName: "現金", accountId: "cash" };
  const findings = findBookChecks(
    [
      line("opening", { ...cash, date: "2031-02-28", amount: 1_000n }),
      line("zero", { ...cash, side: "credit", amount: 1_000n }),
      line("below", { ...cash, date: "2031-03-02", side: "credit", amount: 1n }),
    ],
    from,
    to,
  );
  expect(findings).toMatchObject([{ kind: "cash", entryId: "below", amount: -1n }]);
});

it("checks the opening cash balance before a first-day deposit", () => {
  const cash = { cash: true, accountCode: "1000", accountName: "現金", accountId: "cash" };
  const findings = findBookChecks(
    [
      line("negative", { ...cash, date: "2031-02-28", side: "credit", amount: 1_000n }),
      line("deposit", { ...cash, date: from, amount: 1_000n }),
    ],
    from,
    to,
  );
  expect(findings).toMatchObject([
    { kind: "cash", entryId: "negative", date: from, amount: -1_000n },
  ]);
});

it("matches clearing lines oldest first and counts only amounts older than 30 days", () => {
  const advance = { accountCode: "1360", accountName: "仮払金", accountId: "advance" };
  const findings = findBookChecks(
    [
      line("old", { ...advance, date: "2031-02-26", amount: 1000n }),
      line("boundary", { ...advance, amount: 1_000n }),
      line("clear", { ...advance, side: "credit", date: "2031-03-05", amount: 400n }),
    ],
    from,
    to,
  );
  expect(findings).toMatchObject([{ kind: "advances", entryId: "old", amount: 600n }]);
});

it("finds wrong tax kinds without treating a rate or transitional credit as a different kind", () => {
  const finding = findBookChecks(
    [
      line("interest", {
        amount: 100n,
        accountCode: "4500",
        defaultTax: "sales_exempt",
        tax: "sales_10",
      }),
      line("rate", { amount: 100n, tax: "purchase_8r" }),
    ],
    from,
    to,
  );
  expect(finding).toMatchObject([{ kind: "tax", entryId: "interest" }]);
});

it("requires a partner on accruals, leaving settlements and named partners alone", () => {
  const leads = findBookChecks(
    [
      line("sale", { accountCode: "1200" }),
      line("paid", { accountCode: "1200", side: "credit" }),
      line("named", { accountCode: "2000", side: "credit", partnerId: "partner" }),
      line("buy", { accountCode: "2000", side: "credit" }),
    ],
    from,
    to,
  );
  expect(leads.map(({ kind, entryId }) => [kind, entryId])).toEqual([
    ["partner", "buy"],
    ["partner", "sale"],
  ]);
});

it("finds live large supplies at 100,000 yen and ignores corrected or smaller lines", () => {
  const findings = findBookChecks(
    [line("current"), line("corrected", { inForce: false }), line("small", { amount: 99_999n })],
    from,
    to,
  );
  expect(findings).toMatchObject([{ kind: "supplies", entryId: "current" }]);
});

it("finds an overdue year when the next fiscal year has not been created", () => {
  const year = { id: "first", no: 1, endDate: "2031-03-31" as const, status: "open" };
  expect(
    findBookChecks([], "2031-05-01", "2031-05-31", { year, today: "2031-06-01" }),
  ).toMatchObject([{ kind: "previousYearOpen", destination: { type: "closing", year: 1 } }]);
});

it("adds four checks using closing balances, the transaction date and the previous filing deadline", () => {
  const year = { id: "current", no: 2, endDate: "2031-03-31" as const, status: "open" };
  const previous = { id: "previous", no: 1, endDate: "2030-03-31" as const, status: "closing" };
  const deposit = {
    accountId: "deposit",
    accountCode: "2300",
    accountName: "預り金",
    subAccountId: "tax",
    subAccountName: "源泉所得税",
    tax: "na",
    defaultTax: "na",
  };
  const officer = {
    accountId: "officer",
    accountCode: "1390",
    accountName: "役員貸付金",
    tax: "na",
    defaultTax: "na",
  };
  const inputs = [
    line("carried", { ...deposit, date: "2031-02-28", side: "credit", amount: 500n }),
    line("paid", { ...deposit, amount: 600n }),
    line("other-sub", { ...deposit, subAccountId: "insurance", side: "credit", amount: 200n }),
    line("loan", { ...officer, amount: 1_000n }),
    line("unregistered", { registration: "not_registered", amount: 200n }),
    line("extra-line", { entryId: "unregistered", registration: "not_registered", amount: 100n }),
    line("unchecked", { registration: "unknown", amount: 100n }),
    line("no-invoice", { tax: "purchase_10_ni", registration: "not_registered", amount: 100n }),
  ];
  const findings = findBookChecks(inputs, from, to, { year, previous, today: to });
  expect(findings).toHaveLength(4);
  expect(findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "negativeCustody",
        amount: -100n,
        destination: { type: "ledger", accountId: "deposit", subAccountId: "tax" },
      }),
      expect.objectContaining({
        kind: "officerBalance",
        amount: 1_000n,
        help: "利息の計上を確かめる",
      }),
      expect.objectContaining({ kind: "registrationTax", entryId: "unregistered", amount: 300n }),
      expect.objectContaining({
        kind: "previousYearOpen",
        date: "2030-05-31",
        destination: { type: "closing", year: 1 },
      }),
    ]),
  );
  const beforeEnd = findBookChecks(inputs, from, to, { year, previous, today: from });
  expect(
    beforeEnd.some((item) => item.kind === "negativeCustody" || item.kind === "officerBalance"),
  ).toBe(false);
  expect(findBookChecks([], from, to, { year, previous, today: "2030-05-31" })).toEqual([]);
});

it("lists 8% while food is at 1%, and 1% afterwards", () => {
  const food = (id: string, date: BookCheckLine["date"], overrides: Partial<BookCheckLine> = {}) =>
    line(id, { date, tax: "purchase_8r", defaultTax: "purchase_8r", amount: 1_080n, ...overrides });
  const one = { tax: "purchase_1r", defaultTax: "purchase_1r" };
  const sales = { tax: "sales_8r", defaultTax: "sales_8r", accountCode: "4010" };
  const found = (
    lines: BookCheckLine[],
    start: BookCheckLine["date"],
    end: BookCheckLine["date"],
  ) =>
    findBookChecks(lines, start, end)
      .filter((item) => item.kind === "foodTax")
      .map((item) => [item.key, item.amount]);

  expect(
    found(
      [
        food("before", "2027-03-31"),
        food("purchase", "2027-04-01"),
        food("second-line", "2027-04-01", { entryId: "purchase", amount: 540n }),
        food("sale", "2027-04-02", { ...sales, side: "credit" }),
        food("books", "2027-04-03", { tax: "purchase_8r_books_small" }),
        food("one", "2027-04-02", one),
        food("newspaper", "2027-04-02", { accountCode: "5420" }),
        food("reversal", "2027-04-02", { kind: "reversal", inForce: false }),
        food("voided", "2027-04-02", { inForce: false }),
        food("sale-return", "2027-04-02", { ...sales, side: "debit" }),
        food("purchase-return", "2027-04-02", { side: "credit" }),
        food("corrected", "2027-04-02", { replacesDate: "2027-03-20" }),
        food("corrected-later", "2027-04-04", { replacesDate: "2027-04-02" }),
      ],
      "2027-03-01",
      "2027-04-30",
    ),
  ).toEqual([
    ["corrected-later", 1_080n],
    ["books", 1_080n],
    ["sale", 1_080n],
    ["purchase", 1_620n],
  ]);

  expect(
    found(
      [
        food("last-day", "2029-03-31", one),
        food("one", "2029-04-01", one),
        food("eight", "2029-04-01"),
        food("return", "2029-04-02", { ...one, side: "credit" }),
        food("corrected", "2029-04-02", { ...one, replacesDate: "2029-03-31" }),
        food("reversal", "2029-04-02", { ...one, kind: "reversal", inForce: false }),
      ],
      "2029-03-01",
      "2029-04-30",
    ),
  ).toEqual([["one", 1_080n]]);
});

it("checks the registration of a 1% purchase too", () => {
  const findings = findBookChecks(
    [
      line("food", {
        date: "2027-04-01",
        amount: 1_010n,
        tax: "purchase_1r",
        registration: "not_registered",
      }),
    ],
    "2027-04-01",
    "2027-04-30",
  );
  expect(findings).toMatchObject([{ kind: "registrationTax", entryId: "food" }]);
});
