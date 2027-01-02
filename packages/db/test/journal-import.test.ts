import { expect, it } from "vitest";
import {
  CHART_TEMPLATE,
  STANDARD_TAX_RATE_RULES,
  TAX_CATEGORIES,
  type AccountingMethod,
} from "@niho-finance/ledger";
import { previewJournalImport, type Db } from "../src";
import { toDbDate } from "../src/dates";
import { fixture, freeeFixture } from "./support/journal-import";
import { freeeJournal, freeeNewCsvHeader } from "../../importers/test/fixtures/journal/freee";

function book(accountingMethod: AccountingMethod, consumptionTax = "general") {
  const empty = { findMany: () => [] };
  return {
    fiscalYear: {
      findFirst: () => ({
        id: "year8",
        no: 8,
        startDate: toDbDate("2026-04-01"),
        endDate: toDbDate("2027-03-31"),
        status: "open",
        nextEntryNo: 1,
        lockedThrough: null,
        consumptionTax,
        accountingMethod,
      }),
    },
    company: { findFirst: () => ({ foundedOn: toDbDate("2019-04-01") }) },
    nihoAppWalletLink: { count: () => 0 },
    journalEntry: { ...empty, count: () => 0 },
    walletTransaction: empty,
    journalImport: { findFirst: () => null },
    account: { findMany: () => CHART_TEMPLATE.map((a) => ({ ...a, id: a.code, isActive: true })) },
    segment: { findMany: () => [{ code: "corporate", id: "corporate", name: "共通" }] },
    subAccount: empty,
    partner: empty,
    taxCategory: { findMany: () => TAX_CATEGORIES },
    taxRateRule: {
      findMany: () =>
        STANDARD_TAX_RATE_RULES.map((rule) => ({
          ...rule,
          effectiveFrom: toDbDate(rule.effectiveFrom),
          effectiveTo: rule.effectiveTo ? toDbDate(rule.effectiveTo) : null,
        })),
    },
  } as unknown as Db;
}
it.each([true, false])("第8期の40本を照合する 税抜 %s", async (exclusive) => {
  const db = book(exclusive ? "tax_exclusive" : "tax_inclusive");
  const input = fixture(exclusive);
  const preview = await previewJournalImport(db, input);
  expect(preview.reasons).toEqual([]);
  expect(preview.reconciliation.matched).toBe(true);
  expect(preview.reconciliation.rows.every((row) => !row.different)).toBe(true);
  expect(preview.reconciliation.taxTotals).toContainEqual({
    code: "purchase_10_ni",
    amount: exclusive ? 2040n : 2200n,
    taxAmount: 200n,
  });
  expect(preview.entryCount).toBe(40);
  expect((await previewJournalImport(db, { ...input, trialBalances: [] })).reasons).toContain(
    "差額が残る理由を入力してください",
  );
});
it("税抜経理の会社に、内税で書かれた行を税額で分けて取り込む", async () => {
  const input = fixture(false);
  input.file.bytes = String(input.file.bytes).replaceAll("課対仕入", "課対仕入内");
  input.trialBalances = fixture(true).trialBalances;
  const preview = await previewJournalImport(book("tax_exclusive"), input);
  expect(preview.reasons).toEqual([]);
  expect(preview.reconciliation.matched).toBe(true);
  const separate = await previewJournalImport(book("tax_inclusive"), fixture(true));
  expect(separate.reasons.join()).toContain("ファイルは税抜経理");
});
it("試算表だけの科目と除外行を区別する", async () => {
  const input = fixture(false);
  const file = input.trialBalances![0]!;
  file.bytes = String(file.bytes) + "\n独自集計,0,12,0,12";
  const db = book("tax_inclusive");
  expect((await previewJournalImport(db, input)).missing).toMatchObject([{ name: "独自集計" }]);
  file.excludedRows = [5];
  const preview = await previewJournalImport(db, input);
  expect(preview.reconciliation).toMatchObject({
    matched: true,
    excludedCount: 1,
    excluded: [{ row: 5, name: "独自集計" }],
  });
});
it.each([true, false])(
  "freee の3つのファイルを、列を選ばずに照合する 税抜 %s",
  async (exclusive) => {
    const db = book(exclusive ? "tax_exclusive" : "tax_inclusive");
    const input = freeeFixture(exclusive);
    const preview = await previewJournalImport(db, input);
    expect(preview.balances.map((b) => b.needsColumns)).toEqual([false, false]);
    expect(preview.missing.map((item) => [item.type, item.name, item.count])).toEqual([
      ["partner", "架空工房", 1],
      ["partner", "架空商会", 1],
    ]);
    const made = await previewJournalImport(db, {
      ...input,
      createPartners: ["架空工房", "架空商会"],
    });
    expect(made.missing).toEqual([]);
    expect(made.reasons).toEqual([]);
    expect(made.reconciliation.matched).toBe(true);
    await expect(
      previewJournalImport(db, { ...input, createPartners: ["別の店"] }),
    ).rejects.toThrow("ファイルにある取引先を選んでください");
  },
);
it("freee の（新）CSV は、一般課税の会社だけ止める", async () => {
  const input = freeeFixture(false);
  input.trialBalances = [];
  input.file.bytes = freeeJournal(
    [
      {
        取引日: "2026/12/01",
        借方勘定科目: "消耗品費",
        借方金額: "1100",
        借方税区分: "課対仕入10%",
        借方税金額: "100",
        貸方勘定科目: "現金",
        貸方金額: "1100",
      },
    ],
    freeeNewCsvHeader,
  );
  const reasons = async (consumptionTax: string) =>
    (await previewJournalImport(book("tax_inclusive", consumptionTax), input)).reasons.join();
  expect(await reasons("general")).toContain("freee汎用形式");
  expect(await reasons("simplified")).not.toContain("freee汎用形式");
  expect(await reasons("exempt")).not.toContain("freee汎用形式");
});
