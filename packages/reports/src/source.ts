/**
 * The input of every report (14-reports §13): the master data and the posted entries, loaded by
 * `@niho-finance/db` (`loadReportSource`) or built by a test fixture. Everything is derived from
 * this at request time; nothing is stored (00-overview §5 "derive, don't sync").
 */
import { firstFiscalYear, isFoundingYear } from "@niho-finance/ledger";
import type {
  AccountGroup,
  AccountingMethod,
  AccountKind,
  CalendarDate,
  ConsumptionTaxMethod,
  EntryKind,
  EntryStatus,
  FiscalYearStatus,
  Money,
  Side,
  SourceKind,
  WalletKind,
} from "@niho-finance/ledger";

import type { CashflowCategory } from "./cashflow-monthly";

export interface ReportCompany {
  name: string;
  /** 設立日, used by beancount `open` directives. */
  foundedOn: CalendarDate;
}

export interface ReportFiscalYear {
  id: string;
  /** 第 n 期 */
  no: number;
  startDate: CalendarDate;
  endDate: CalendarDate;
  lockedThrough: CalendarDate | null;
  status: FiscalYearStatus;
  consumptionTax: ConsumptionTaxMethod;
  accountingMethod: AccountingMethod;
}

export const PLANNING_ROLE_LABELS = {
  sales: "売上",
  officer_pay: "役員報酬",
  salary: "給料手当",
  employer_insurance: "法定福利費",
  other_personnel: "賞与・その他の人件費",
  contract: "業務委託費",
  other_expense: "その他の経費",
} as const;
export type PlanningRole = keyof typeof PLANNING_ROLE_LABELS;

export function isPersonnelRole(role: PlanningRole | null | undefined) {
  return (
    role === "officer_pay" ||
    role === "salary" ||
    role === "employer_insurance" ||
    role === "other_personnel"
  );
}

export interface ReportAccount {
  standardChart?: boolean;
  id: string;
  code: string;
  name: string;
  kind: AccountKind;
  group: AccountGroup;
  isCashLike: boolean;
  cashflowCategory?: CashflowCategory | null;
  planningRole?: PlanningRole | null;
  isActive: boolean;
  sortOrder: number;
}

export interface ReportSubAccount {
  id: string;
  accountId: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
  /**
   * The partner of the sub-account (`SubAccount.partnerId`): a line without its own partner
   * counts for it (14-reports §15.1). Optional so that fixtures without partners stay short.
   */
  partnerId?: string | null;
}

export interface ReportSegment {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  sortOrder: number;
}

export interface ReportPartner {
  id: string;
  name: string;
}

export interface ReportTaxCategory {
  code: string;
  name: string;
}

export interface ReportMemoTag {
  id: string;
  name: string;
}

export interface ReportWallet {
  id: string;
  name: string;
  kind: WalletKind;
  accountId: string;
  subAccountId: string | null;
  isActive: boolean;
}

export interface ReportLine {
  lineNo: number;
  side: Side;
  accountId: string;
  subAccountId: string | null;
  amount: Money;
  taxCategoryCode: string;
  taxAmount: Money;
  segmentId: string | null;
  partnerId: string | null;
  description: string | null;
  memoTagIds: readonly string[];
}

/** A posted entry with everything the reports show. Compatible with the ledger's `LedgerEntry`. */
export interface ReportEntry {
  id: string;
  fiscalYearId: string;
  no: number;
  entryDate: CalendarDate;
  description: string;
  kind: EntryKind;
  sourceKind: SourceKind;
  status: EntryStatus;
  reversalOfId: string | null;
  replacedById: string | null;
  voidReason: string | null;
  evidenceIds?: readonly string[];
  lines: readonly ReportLine[];
}

export interface ReportEvidence {
  id: string;
  date: CalendarDate;
  amount: Money;
  title: string;
}

export interface ReportSource {
  hasFixedAssets?: boolean;
  company: ReportCompany;
  /** In order of `no`. */
  fiscalYears: readonly ReportFiscalYear[];
  accounts: readonly ReportAccount[];
  subAccounts: readonly ReportSubAccount[];
  segments: readonly ReportSegment[];
  partners: readonly ReportPartner[];
  taxCategories: readonly ReportTaxCategory[];
  memoTags: readonly ReportMemoTag[];
  wallets: readonly ReportWallet[];
  /** Every entry of the book (all fiscal years, voided ones and reversals included), any order. */
  entries: readonly ReportEntry[];
  evidenceCandidates?: readonly ReportEvidence[];
}

/**
 * The 決算振替 of one fiscal year (`kind = closing`, made by the year-end close, #14) and their
 * reversals (a close taken back): the pair nets to 0, but keeping only the reversal would move the
 * year's P&L twice.
 */
export function closingEntryIdsOf(
  entries: readonly ReportEntry[],
  fiscalYearId: string,
): Set<string> {
  const closing = new Set<string>();
  for (const entry of entries) {
    if (entry.kind === "closing" && entry.fiscalYearId === fiscalYearId) closing.add(entry.id);
  }
  const ids = new Set(closing);
  for (const entry of entries) {
    if (entry.kind === "reversal" && entry.reversalOfId && closing.has(entry.reversalOfId)) {
      ids.add(entry.id);
    }
  }
  return ids;
}

/**
 * The source without the 決算振替 of `fiscalYearId` (14-reports §1): the P&L of the year is shown as
 * earned, not moved to 繰越利益剰余金 by the close. Earlier years' closing entries stay (they open
 * the year's 繰越利益剰余金).
 */
export function withoutClosingOf<S extends ReportSource>(source: S, fiscalYearId: string): S {
  const ids = closingEntryIdsOf(source.entries, fiscalYearId);
  return ids.size === 0
    ? source
    : { ...source, entries: source.entries.filter((entry) => !ids.has(entry.id)) };
}

export type AdjustmentFilter = "include" | "exclude" | "only";

/** Filter the selected year's closing adjustments with their reversals as a unit. */
export function withAdjustmentFilter<S extends ReportSource>(
  source: S,
  fiscalYear: ReportFiscalYear,
  filter: AdjustmentFilter,
): S {
  const beforeTransfer = withoutClosingOf(source, fiscalYear.id);
  if (filter === "include") return beforeTransfer;

  const adjustments = new Set(
    beforeTransfer.entries.filter((entry) => entry.kind === "adjusting").map((entry) => entry.id),
  );
  return {
    ...beforeTransfer,
    entries: beforeTransfer.entries.filter((entry) => {
      const matches =
        entry.fiscalYearId === fiscalYear.id &&
        (adjustments.has(entry.id) ||
          (entry.kind === "reversal" &&
            entry.reversalOfId !== null &&
            adjustments.has(entry.reversalOfId)));
      return filter === "only" ? matches : !matches;
    }),
  };
}

/** Lookups over a source. Built once per request with `indexSource`. */
export interface SourceIndex {
  carriedOpeningIds: ReadonlySet<string>;
  accountsById: ReadonlyMap<string, ReportAccount>;
  subAccountsById: ReadonlyMap<string, ReportSubAccount>;
  segmentsById: ReadonlyMap<string, ReportSegment>;
  partnersById: ReadonlyMap<string, ReportPartner>;
  taxCategoriesByCode: ReadonlyMap<string, ReportTaxCategory>;
  memoTagsById: ReadonlyMap<string, ReportMemoTag>;
  fiscalYearsById: ReadonlyMap<string, ReportFiscalYear>;
  entriesById: ReadonlyMap<string, ReportEntry>;
  /** By date, then by number (numbers restart per fiscal year; years do not overlap). */
  entries: readonly ReportEntry[];
}

function byId<T extends { id: string }>(items: readonly T[]): Map<string, T> {
  return new Map(items.map((item) => [item.id, item]));
}

export function compareEntries(a: ReportEntry, b: ReportEntry): number {
  if (a.entryDate !== b.entryDate) return a.entryDate < b.entryDate ? -1 : 1;
  if (a.no !== b.no) return a.no - b.no;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function sortedEntries(entries: Iterable<ReportEntry>): ReportEntry[] {
  return [...entries].sort(compareEntries);
}

export function openingEntryIdsOf(source: ReportSource): Set<string> {
  const first = firstFiscalYear(source.fiscalYears);
  const ids = new Set<string>();
  if (!first) return ids;
  const entries = source.entries.filter((entry) => entry.fiscalYearId === first.id);
  const entriesById = byId(entries);
  const reversals = new Map(entries.map((entry) => [entry.reversalOfId, entry.id]));
  for (const entry of entries) {
    if (entry.kind !== "opening" || entry.entryDate !== first.startDate) continue;
    let current: ReportEntry | undefined = entry;
    while (current && !ids.has(current.id)) {
      ids.add(current.id);
      const reversal = reversals.get(current.id);
      if (reversal) ids.add(reversal);
      current = current.replacedById ? entriesById.get(current.replacedById) : undefined;
    }
  }
  return ids;
}

export function indexSource(source: ReportSource): SourceIndex {
  const first = firstFiscalYear(source.fiscalYears);
  return {
    carriedOpeningIds:
      first && !isFoundingYear(first, source.company.foundedOn)
        ? openingEntryIdsOf(source)
        : new Set(),
    accountsById: byId(source.accounts),
    subAccountsById: byId(source.subAccounts),
    segmentsById: byId(source.segments),
    partnersById: byId(source.partners),
    taxCategoriesByCode: new Map(source.taxCategories.map((tax) => [tax.code, tax])),
    memoTagsById: byId(source.memoTags),
    fiscalYearsById: byId(source.fiscalYears),
    entriesById: byId(source.entries),
    entries: sortedEntries(source.entries),
  };
}

export function requireAccount(index: SourceIndex, accountId: string): ReportAccount {
  const account = index.accountsById.get(accountId);
  if (!account) throw new Error(`reports: account ${accountId} is not in the source`);
  return account;
}

/** 「科目 / 補助科目」 */
export function accountLabel(index: SourceIndex, accountId: string, subAccountId: string | null) {
  const account = requireAccount(index, accountId);
  const sub = subAccountId ? index.subAccountsById.get(subAccountId) : undefined;
  return sub ? `${account.name} / ${sub.name}` : account.name;
}

export function compareAccounts(a: ReportAccount, b: ReportAccount): number {
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

export function compareSubAccounts(a: ReportSubAccount, b: ReportSubAccount): number {
  return a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function compareSegments(a: ReportSegment, b: ReportSegment): number {
  return a.sortOrder - b.sortOrder || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}
