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
