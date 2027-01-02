import { addDays } from "@niho-finance/ledger";
import { expect, it } from "vitest";
import {
  buildAccountDetails,
  journalEntries,
  journalCsvRows,
  buildYayoiJournalExport,
  buildCashbook,
  buildCashflowForecast,
  buildCashReport,
  buildFinancialStatements,
  buildGeneralLedger,
  buildMonthlyCashflow,
  buildSubsidiaryLedger,
  buildTrialBalance,
  buildTrialBalanceComparison,
  buildCorporateFiling,
  buildConsumptionFiling,
  type ReportPeriod,
  type ReportWallet,
} from "../src";
import { BOOK, entry, FY2 } from "./financial-statements/fixture";

const fy = { ...FY2, no: 8 };
const period: ReportPeriod = {
  fiscalYear: fy,
  from: fy.startDate,
  to: fy.endDate,
  preset: "year",
  segmentId: null,
};
const wallet: ReportWallet = {
  id: "wallet",
  name: "架空銀行",
  kind: "bank",
  accountId: "acc:1100",
  subAccountId: "sub:bank",
  isActive: true,
};
function opening(no: number, deposit: bigint) {
  return entry({
    id: "opening" + no,
    no,
    fy,
    date: fy.startDate,
    description: "開始残高",
    kind: "opening",
    source: "system",
    lines: [
      { account: "1100", sub: "bank", side: "debit", amount: deposit },
      { account: "1200", partner: "cloud", side: "debit", amount: 340000n },
      { account: "2000", side: "credit", amount: 210000n },
      { account: "2600", side: "credit", amount: 800000n },
      { account: "3000", side: "credit", amount: 500000n },
      { account: "3200", side: "credit", amount: deposit - 1170000n },
    ],
  });
}
const sale = entry({
  id: "sale",
  no: 2,
  fy,
  date: fy.startDate,
  description: "入金",
  lines: [
    { account: "1100", sub: "bank", side: "debit", amount: 50000n },
    { account: "4090", side: "credit", amount: 50000n },
  ],
});
const original = opening(1, 1200000n);
const replacement = opening(4, 1250000n);
const reversal = {
  ...original,
  id: "reverse",
  no: 3,
  kind: "reversal" as const,
  reversalOfId: original.id,
  lines: original.lines.map((line) => ({
    ...line,
    side: line.side === "debit" ? ("credit" as const) : ("debit" as const),
  })),
};
const corrected = {
  ...original,
  status: "voided" as const,
  replacedById: replacement.id,
  voidReason: "残高訂正",
};
const source = {
  ...BOOK,
  company: { ...BOOK.company, foundedOn: "2019-10-01" as const },
  fiscalYears: [fy],
  wallets: [wallet],
  entries: [original, sale],
};
it.each([false, true])(
  "carries opening balances once with a same-day sale (corrected: %s)",
  (changed) => {
    const book = changed
      ? { ...source, entries: [replacement, reversal, sale, corrected] }
      : source;
    const deposit = changed ? 1250000n : 1200000n;
    const retained = changed ? 80000n : 30000n;
    const expected = { opening: deposit, debit: 50000n, credit: 0n };
    const journal = journalEntries(book, period);
    expect(journal).toHaveLength(changed ? 4 : 2);
    expect(journalCsvRows(journal).some((row) => row[2] === "開始残高")).toBe(true);
    expect(buildYayoiJournalExport(book, period).rows.some((row) => row.includes("開始残高"))).toBe(
      true,
    );
    const trial = buildTrialBalance(book, period);
    for (const [code, amount] of Object.entries({
      "1100": deposit,
      "1200": 340000n,
      "2000": 210000n,
      "2600": 800000n,
      "3000": 500000n,
      "3200": retained,
    })) {
      const row = trial.balanceSheet.rows.find((r) => r.code === code && r.kind === "account");
      expect(row?.value).toMatchObject({
        opening: amount,
        debit: code === "1100" ? 50000n : 0n,
        credit: 0n,
      });
    }
    expect(trial.balanceSheet.rows.find((r) => r.subAccountId === "sub:bank")?.value).toMatchObject(
      expected,
    );
    expect(trial.check.ok).toBe(true);
    expect(buildTrialBalanceComparison(book, period, "previous-end").previous).toBeNull();
    for (const ledger of [
      buildGeneralLedger(book, period, { accountId: wallet.accountId }),
      buildCashbook(book, period, wallet),
    ]) {
      expect(ledger).toMatchObject({
        opening: deposit,
        debitTotal: 50000n,
        creditTotal: 0n,
        closing: deposit + 50000n,
      });
      expect(ledger.rows.map((row) => row.entryId)).toEqual(["sale"]);
    }
    expect(
      buildSubsidiaryLedger(book, period, { accountId: "acc:1200" }, "partner").rows[0],
    ).toMatchObject({ opening: 340000n, debit: 0n, credit: 0n });
    expect(buildCashReport(book, period).wallets[0]?.balance).toBe(deposit + 50000n);
    const forecast = buildCashflowForecast(
      book,
      { recurring: [], deadlines: [], receivables: [], payables: [] },
      { start: fy.startDate },
    );
    const actual = buildMonthlyCashflow(book, forecast).columns.filter(
      (column) => column.kind === "actual",
    );
    expect(actual).toHaveLength(1);
    expect(actual[0]).toMatchObject({
      from: fy.startDate,
      opening: deposit,
      closing: deposit + 50000n,
      movements: [{ amount: 50000n }],
    });
    const statements = buildFinancialStatements(book, fy.id);
    expect(statements.openingBalanceSheet).toBeNull();
    expect(statements.equityStatement.capital).toMatchObject({ opening: 500000n, issuance: 0n });
    expect(statements.equityStatement.netAssetsTotal).toMatchObject({
      opening: 500000n + retained,
      closing: 550000n + retained,
    });
    expect(statements.checks.equityMatchesBalanceSheet).toBe(true);
    const details = buildAccountDetails(book, fy.id);
    expect(details.rows.find((row) => row.accountCode === "1100")).toMatchObject({
      ...expected,
      closing: deposit + 50000n,
    });
    expect(details.rows.find((row) => row.accountCode === "1200")).toMatchObject({
      opening: 340000n,
      debit: 0n,
      credit: 0n,
    });
  },
);
it("keeps the carried opening in a period that starts before the books", () => {
  const early: ReportPeriod = { ...period, from: addDays(fy.startDate, -30), preset: "custom" };
  const expected = { opening: 1200000n, debitTotal: 50000n, closing: 1250000n };
  for (const ledger of [
    buildGeneralLedger(source, early, { accountId: wallet.accountId }),
    buildCashbook(source, early, wallet),
  ]) {
    expect(ledger).toMatchObject(expected);
    expect(ledger.rows.map((row) => row.entryId)).toEqual(["sale"]);
  }
  const deposit = buildTrialBalance(source, early).balanceSheet.rows.find(
    (row) => row.code === "1100" && row.kind === "account",
  );
  expect(deposit?.value).toMatchObject({ opening: 1200000n, debit: 50000n });
});
it("marks absent prior returns as unavailable", () => {
  const statements = buildFinancialStatements(source, fy.id);
  const corporate = buildCorporateFiling(source, statements, [], {}, null, []);
  expect(corporate?.intermediate[0]?.rows[0]?.value).toBe("資料なし");
  const consumption = buildConsumptionFiling(source, fy.id, {}, null, null);
  expect(consumption?.interim.required).toBeNull();
  expect(consumption?.interimSection.rows[0]?.value).toBe("資料なし");
});
