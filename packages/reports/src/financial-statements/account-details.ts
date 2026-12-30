/**
 * 勘定科目内訳明細書の元データ (17-financial-statements §7): what the tax accountant needs to fill in
 * the 内訳書 (the forms themselves are not made here). One CSV, aggregated per account × sub-account
 * × partner (the line's partner, else the sub-account's). Balance-sheet accounts carry the opening
 * balance, the year's debits and credits and the closing balance; P&L accounts the year's amount.
 * Custom accounts use their names and groups.
 */
import { findTemplateAccount, isFoundingYear, normalSide, type Money } from "@niho-finance/ledger";
import { csvText, encodeCsv } from "../csv";
import { reportFileName } from "../format";
import {
  requireFiscalYear,
  yearEntries,
  type FinancialStatementsAccount,
  type FinancialStatementsFiscalYear,
  type FinancialStatementsSource,
} from "./source";

export interface AccountDetailSchedule {
  key: string;
  /** 内訳書の名前 */
  name: string;
  /** Standard chart codes, in the order to show. */
  accountCodes: readonly string[];
}

export const ACCOUNT_DETAIL_SCHEDULES: readonly AccountDetailSchedule[] = [
  { key: "deposits", name: "預貯金等の内訳書", accountCodes: ["1000", "1100", "1150"] },
  { key: "receivables", name: "売掛金（未収入金）の内訳書", accountCodes: ["1200", "1250"] },
  { key: "notesReceivable", name: "受取手形の内訳書", accountCodes: ["1210"] },
  {
    key: "advances",
    name: "仮払金（前渡金）・貸付金の内訳書",
    accountCodes: ["1310", "1320", "1360", "1650"],
  },
  { key: "inventory", name: "棚卸資産の内訳書", accountCodes: ["1270", "1280"] },
  { key: "securities", name: "有価証券の内訳書", accountCodes: ["1260"] },
  { key: "property", name: "固定資産（土地・建物）の内訳書", accountCodes: ["1480", "1490"] },
  { key: "notesPayable", name: "支払手形の内訳書", accountCodes: ["2010"] },
  {
    key: "payables",
    name: "買掛金（未払金・未払費用）の内訳書",
    accountCodes: ["2000", "2100", "2110"],
  },
  {
    key: "receipts",
    name: "仮受金（前受金・預り金）の内訳書",
    accountCodes: ["2200", "2300", "2350"],
  },
  {
    key: "borrowings",
    name: "借入金及び支払利子の内訳書",
    accountCodes: ["2400", "2500", "2600", "5500"],
  },
  {
    key: "officers",
    name: "役員報酬手当等及び人件費の内訳書",
    accountCodes: ["5200", "5210", "5215", "5220"],
  },
  { key: "rent", name: "地代家賃等の内訳書", accountCodes: ["5300"] },
  {
    key: "miscellaneous",
    name: "雑益、雑損失等の内訳書",
    accountCodes: ["4510", "5465", "5600", "5610"],
  },
  { key: "outside", name: "内訳書の対象外", accountCodes: [] },
];

const customRules = [
  ["deposits", "asset", /現金|預金/],
  ["notesReceivable", "asset", /受取手形/],
  ["receivables", "asset", /売掛|未収/],
  ["advances", "asset", /仮払|前渡|前払金|貸付/],
  ["inventory", "asset", /商品|製品|原材料|仕掛|貯蔵/],
  ["securities", "asset", /有価証券/],
  ["property", "asset", /土地|建物(?!附属設備|付属設備)/],
  ["notesPayable", "liability", /支払手形/],
  ["payables", "liability", /買掛|未払/],
  ["receipts", "liability", /前受|預り|仮受/],
  ["borrowings", "liability", /借入/],
  ["officers", "expense", /役員報酬|給料|給与|賞与|雑給|法定福利/],
  ["rent", "expense", /家賃|地代/],
] as const;

function fits(
  key: (typeof customRules)[number][0],
  group: FinancialStatementsAccount["group"],
  name: string,
) {
  switch (key) {
    case "property":
      return group === "fixed_assets";
    case "advances":
      return group === "current_assets" || /貸付/.test(name);
    case "receivables":
    case "notesReceivable":
    case "inventory":
      return group === "current_assets";
    case "officers":
    case "rent":
      return group === "sga";
    case "deposits":
    case "securities":
    case "notesPayable":
    case "payables":
    case "receipts":
    case "borrowings":
      return true;
  }
}

export function accountDetailSchedule(account: FinancialStatementsAccount) {
  const { code, group, name, kind, isCashLike } = account;
  if (group === "deferred_assets" || /減価償却累計額|仮[払受]消費税/.test(name)) return undefined;
  const template = findTemplateAccount(code);
  const standard = template?.name === name && template.group === group;
  if (standard) {
    const schedule = ACCOUNT_DETAIL_SCHEDULES.find((item) => item.accountCodes.includes(code));
    if (schedule) return schedule;
  }
  const matched = standard
    ? []
    : customRules.filter(([, type, words]) => type === kind && words.test(name));
  // 名称が複数の内訳書に当たるときや、決算書の区分と合わないときは決めずに「対象外」へ出し、確認してもらう。
  const custom = matched.length === 1 && fits(matched[0]![0], group, name) ? matched[0]![0] : null;
  const key = kind === "asset" && isCashLike ? "deposits" : custom;
  const fallback = kind === "asset" || kind === "liability" ? "outside" : undefined;
  return ACCOUNT_DETAIL_SCHEDULES.find((item) => item.key === (key ?? fallback));
}

export interface AccountDetailRow {
  /** 内訳書の名前 */
  schedule: string;
  /** The 合計 row of a 内訳書. */
  total: boolean;
  accountId: string | null;
  accountCode: string;
  accountName: string;
  subAccountName: string | null;
  /** 「合計」 on the total row. */
  partnerName: string | null;
  partnerAddress: string | null;
  /** Balance-sheet accounts (normal side); `null` for P&L accounts. */
  opening: Money | null;
  debit: Money | null;
  credit: Money | null;
  closing: Money | null;
  /** P&L accounts: the year's amount (normal side); `null` for balance-sheet accounts. */
  periodAmount: Money | null;
  /** Lines of the year aggregated. */
  lineCount: number;
}

export interface AccountDetails {
  fiscalYear: FinancialStatementsFiscalYear;
  rows: AccountDetailRow[];
}

export const ACCOUNT_DETAILS_CSV_HEADER = [
  "内訳書",
  "科目コード",
  "科目",
  "補助科目",
  "取引先",
  "取引先の所在地",
  "期首残高",
  "期中の借方",
  "期中の貸方",
  "期末残高",
  "期中の金額",
  "件数",
] as const;

export const ACCOUNT_DETAILS_TOTAL_LABEL = "合計";

interface Cell {
  account: FinancialStatementsAccount;
  subAccountId: string | null;
  partnerId: string | null;
  openingNet: Money;
  debit: Money;
  credit: Money;
  lineCount: number;
}

function isBalanceSheet(account: FinancialStatementsAccount): boolean {
  return account.kind === "asset" || account.kind === "liability" || account.kind === "equity";
}

export function buildAccountDetails(
  source: FinancialStatementsSource,
  fiscalYearId: string,
): AccountDetails {
  const fiscalYear = requireFiscalYear(source, fiscalYearId);
  const parts = yearEntries(source, fiscalYear);
  const scheduleOf = new Map<string, AccountDetailSchedule>();
  for (const account of source.accounts) {
    const schedule = accountDetailSchedule(account);
    if (schedule) scheduleOf.set(account.id, schedule);
  }
  const subAccounts = new Map(source.subAccounts.map((sub) => [sub.id, sub]));
  const partners = new Map(source.partners.map((partner) => [partner.id, partner]));
  const accountsById = new Map(source.accounts.map((account) => [account.id, account]));

  const cells = new Map<string, Cell>();
  const add = (entries: typeof parts.year, inYear: boolean) => {
    for (const entry of entries) {
      for (const line of entry.lines) {
        if (!scheduleOf.has(line.accountId)) continue;
        const account = accountsById.get(line.accountId);
        if (!account) continue;
        // Balance-sheet accounts open with the earlier lines; P&L accounts count the year only.
        if (!inYear && !isBalanceSheet(account)) continue;
        const subAccountId = line.subAccountId ?? null;
        const partnerId =
          line.partnerId ??
          (subAccountId ? (subAccounts.get(subAccountId)?.partnerId ?? null) : null);
        const key = `${account.id}|${subAccountId ?? ""}|${partnerId ?? ""}`;
        let cell = cells.get(key);
        if (!cell) {
          cell = {
            account,
            subAccountId,
            partnerId,
            openingNet: 0n,
            debit: 0n,
            credit: 0n,
            lineCount: 0,
          };
          cells.set(key, cell);
        }
        const net = line.side === "debit" ? line.amount : -line.amount;
        if (!inYear) {
          cell.openingNet += net;
          continue;
        }
        if (line.side === "debit") cell.debit += line.amount;
        else cell.credit += line.amount;
        cell.lineCount += 1;
      }
    }
  };
  add(parts.before, false);
  if (!isFoundingYear(fiscalYear, source.company.foundedOn)) {
    add(parts.opening, false);
    add(parts.during, true);
  } else add(parts.year, true);

  const detail = (cell: Cell): AccountDetailRow => {
    const sign = normalSide(cell.account.kind) === "debit" ? 1n : -1n;
    const movement = sign * (cell.debit - cell.credit);
    const sub = cell.subAccountId ? subAccounts.get(cell.subAccountId) : undefined;
    const partner = cell.partnerId ? partners.get(cell.partnerId) : undefined;
    const balanceSheet = isBalanceSheet(cell.account);
    const opening = sign * cell.openingNet;
    return {
      schedule: scheduleOf.get(cell.account.id)!.name,
      total: false,
      accountId: cell.account.id,
      accountCode: cell.account.code,
      accountName: cell.account.name,
      subAccountName: sub?.name ?? null,
      partnerName: partner?.name ?? null,
      partnerAddress: partner?.address ?? null,
      opening: balanceSheet ? opening : null,
      debit: balanceSheet ? cell.debit : null,
      credit: balanceSheet ? cell.credit : null,
      closing: balanceSheet ? opening + movement : null,
      periodAmount: balanceSheet ? null : movement,
      lineCount: cell.lineCount,
    };
  };

  const rows: AccountDetailRow[] = [];
  for (const schedule of ACCOUNT_DETAIL_SCHEDULES) {
    const list = [...cells.values()]
      .filter((cell) => scheduleOf.get(cell.account.id) === schedule)
      .map(detail)
      .filter(
        (row) =>
          (row.closing ?? 0n) !== 0n ||
          (row.periodAmount ?? 0n) !== 0n ||
          (schedule.key === "outside" && (row.opening !== 0n || row.lineCount > 0)),
      );
    if (list.length === 0) continue;
    list.sort((a, b) => {
      const byAccount = a.accountCode.localeCompare(b.accountCode);
      if (byAccount !== 0) return byAccount;
      const av = a.closing ?? a.periodAmount ?? 0n;
      const bv = b.closing ?? b.periodAmount ?? 0n;
      if (av !== bv) return av > bv ? -1 : 1;
      const an = `${a.subAccountName ?? ""}|${a.partnerName ?? ""}`;
      const bn = `${b.subAccountName ?? ""}|${b.partnerName ?? ""}`;
      return an < bn ? -1 : an > bn ? 1 : 0;
    });
    const sum = (pick: (row: AccountDetailRow) => Money | null): Money | null => {
      const values = list.map(pick).filter((value): value is Money => value !== null);
      return values.length === 0 ? null : values.reduce((a, b) => a + b, 0n);
    };
    rows.push(...list, {
      schedule: schedule.name,
      total: true,
      accountId: null,
      accountCode: "",
      accountName: "",
      subAccountName: null,
      partnerName: ACCOUNT_DETAILS_TOTAL_LABEL,
      partnerAddress: null,
      opening: sum((row) => row.opening),
      debit: sum((row) => row.debit),
      credit: sum((row) => row.credit),
      closing: sum((row) => row.closing),
      periodAmount: sum((row) => row.periodAmount),
      lineCount: list.reduce((total, row) => total + row.lineCount, 0),
    });
  }
  return { fiscalYear, rows };
}

export function accountDetailsCsvRows(details: AccountDetails): (string | bigint | number)[][] {
  const rows: (string | bigint | number)[][] = [[...ACCOUNT_DETAILS_CSV_HEADER]];
  for (const row of details.rows) {
    rows.push([
      row.schedule,
      row.accountCode,
      row.accountName,
      row.subAccountName ?? "",
      row.partnerName ?? "",
      row.partnerAddress ?? "",
      row.opening ?? "",
      row.debit ?? "",
      row.credit ?? "",
      row.closing ?? "",
      row.periodAmount ?? "",
      row.lineCount,
    ]);
  }
  return rows;
}

/** The text of `account-details_<from>-<to>.csv` (CRLF; `accountDetailsCsv` adds the BOM). */
export function accountDetailsCsvText(details: AccountDetails): string {
  return csvText(accountDetailsCsvRows(details));
}

/** `account-details_<from>-<to>.csv`, UTF-8 with a BOM (14 §1). */
export function accountDetailsCsv(details: AccountDetails): {
  fileName: string;
  bytes: Uint8Array;
} {
  return {
    fileName: reportFileName(
      "account-details",
      details.fiscalYear.startDate,
      details.fiscalYear.endDate,
      "csv",
    ),
    bytes: encodeCsv(accountDetailsCsvText(details), "utf8"),
  };
}
