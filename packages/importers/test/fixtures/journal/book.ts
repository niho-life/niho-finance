import {
  CHART_TEMPLATE,
  STANDARD_TAX_RATE_RULES,
  type AccountingMethod,
  type Side,
} from "@niho-finance/ledger";
import {
  csvText,
  buildYayoiJournalExport,
  type ReportLine,
  type ReportSource,
} from "@niho-finance/reports";
import { type JournalContext, type JournalMapping } from "../../../src";

export const date = "2026-04-01";
export const cash = "1000",
  cost = "5330",
  sales = "4090",
  input = "1400",
  output = "2310";
export const accounts = CHART_TEMPLATE.map((account, sortOrder) => ({
  ...account,
  id: account.code,
  isActive: true,
  sortOrder,
}));
export const mapping: JournalMapping = {
  accounts: accounts.map(({ id, name }) => ({ account: name, accountId: id })),
  departments: new Map([["店舗", "shop"]]),
};
export function context(accountingMethod: AccountingMethod = "tax_inclusive"): JournalContext {
  return {
    fiscalYear: {
      startDate: date,
      endDate: "2027-03-31",
      lockedThrough: null,
      status: "open",
      consumptionTax: "general",
      accountingMethod,
    },
    accounts: new Map(accounts.map((a) => [a.id, a])),
    subAccounts: new Map(),
    taxRules: STANDARD_TAX_RATE_RULES,
    commonSegmentId: "common",
    inputTaxAccountId: input,
    outputTaxAccountId: output,
  };
}
export function line(
  side: Side,
  accountId: string,
  amount: bigint,
  taxCategoryCode = "na",
  taxAmount = 0n,
): ReportLine {
  return {
    side,
    accountId,
    amount,
    taxCategoryCode,
    taxAmount,
    subAccountId: null,
    segmentId: "shop",
    partnerId: null,
    description: null,
    memoTagIds: [],
    lineNo: 1,
  };
}
export function exportBook(lines: ReportLine[]) {
  const book: ReportSource = {
    company: { name: "架空商店", foundedOn: date },
    fiscalYears: [],
    accounts,
    subAccounts: [],
    segments: [],
    partners: [],
    taxCategories: [],
    memoTags: [],
    wallets: [],
    entries: [
      {
        id: "entry",
        no: 1,
        entryDate: date,
        kind: "normal",
        status: "posted",
        sourceKind: "manual",
        fiscalYearId: "year",
        description: "備品",
        reversalOfId: null,
        replacedById: null,
        voidReason: null,
        lines,
      },
    ],
  };
  return csvText(buildYayoiJournalExport(book, { from: date, to: date }).rows);
}
export function yayoi(
  flag = "2000",
  debit = "現金",
  amount = "1100",
  credit = "売上高 その他",
  other = "1100",
  day = "R09/04/01",
  closing = "",
) {
  return [
    flag,
    "1",
    closing,
    day,
    debit,
    "",
    "",
    "対象外",
    amount,
    "0",
    credit,
    "",
    "",
    "対象外",
    other,
    "0",
    "摘要",
    "",
    "",
    "0",
    "",
    "",
    "0",
    "0",
    "no",
  ].join(",");
}
export const header =
  "取引日,伝票番号,借方勘定科目,借方金額,借方税区分,借方消費税額,貸方勘定科目,貸方金額,貸方税区分,貸方税額,摘要";
export const purchase = "2026/4/1,1,消耗品費,1099,課対仕入内10%,99,現金,1099,,,購入";
export const balanceHeader = "勘定科目,補助科目,前期繰越,借方金額,貸方金額,期末残高,行の種類";
export const cashTable =
  balanceHeader + "\n [現金] ,,2000,0,1099,901,\n資産合計,,2000,0,1099,901,合計行";
export const costTable = balanceHeader + "\n消耗品費,,0,1099,0,1099,";
