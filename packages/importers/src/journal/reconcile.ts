import { getTaxCategory, normalSide, type AccountRef, type Money } from "@niho-finance/ledger";
import type { ConvertedEntry } from "./convert";
import { accountKey, type JournalMapping } from "./mapping";
import type { SourceTrialBalanceRow } from "./trial-balance";

interface Totals {
  debit: Money;
  credit: Money;
  opening: Money;
  closing: Money;
  inTable: boolean;
  /** Some row of the table has a movement, even if the rows cancel out. */
  moved: boolean;
  inJournal: boolean;
  expectedDebit: Money;
  expectedCredit: Money;
  accountIds: Set<string>;
}
interface TaxTotals {
  amount: Money;
  taxAmount: Money;
}
export interface OpeningBalance {
  accountId: string;
  subAccountId?: string | null;
  partnerId?: string | null;
  amount: Money;
}

/** A 補助科目 already names its partner, which the opening entry may leave out. */
const detailKey = ({ subAccountId, partnerId }: Omit<OpeningBalance, "accountId" | "amount">) =>
  JSON.stringify([subAccountId ?? null, subAccountId ? null : (partnerId ?? null)]);

export function reconcile(
  entries: readonly ConvertedEntry[],
  tables: readonly (readonly SourceTrialBalanceRow[])[],
  openingBalances: readonly OpeningBalance[],
  mapping: JournalMapping,
  accounts: ReadonlyMap<string, AccountRef>,
) {
  const totals = new Map<string, Totals>();
  const taxTotals = new Map<string, TaxTotals>();
  const targets = new Map(mapping.accounts.map((item) => [accountKey(item), item]));
  const byName = new Map<string, Set<string>>();
  for (const { account, accountId } of mapping.accounts) {
    const ids = byName.get(account) ?? new Set<string>();
    ids.add(accountId);
    byName.set(account, ids);
  }
  const unmapped = new Set<string>();
  const openings = new Map<string, Money>();
  const ledger = new Map<string, Money>();
  /** Opening balances below an account the table breaks down by 補助科目: [table, ledger]. */
  const details = new Map<string, Map<string, [Money, Money]>>();
  const resolve = (row: SourceTrialBalanceRow): Omit<OpeningBalance, "amount"> | undefined => {
    const ids = byName.get(row.account);
    const only = ids?.size === 1 ? ids.values().next().value : undefined;
    return targets.get(accountKey(row)) ?? (only ? { accountId: only } : undefined);
  };
  const addDetail = (item: OpeningBalance, side: 0 | 1) => {
    const rows = details.get(item.accountId)!;
    const pair = rows.get(detailKey(item)) ?? [0n, 0n];
    pair[side] += item.amount;
    rows.set(detailKey(item), pair);
  };
  const get = (name: string) => {
    let value = totals.get(name);
    if (!value) {
      value = {
        debit: 0n,
        credit: 0n,
        opening: 0n,
        closing: 0n,
        inTable: false,
        moved: false,
        inJournal: false,
        expectedDebit: 0n,
        expectedCredit: 0n,
        accountIds: new Set(),
      };
      totals.set(name, value);
    }
    return value;
  };
  for (const table of tables) {
    for (const row of table) {
      // A row of zeros (an unused account, a heading) says nothing to compare.
      if (row.isTotal || !(row.opening || row.debit || row.credit || row.closing)) continue;
      const total = get(row.account);
      total.inTable = true;
      total.moved ||= row.debit !== 0n || row.credit !== 0n;
      total.opening += row.opening;
      total.closing += row.closing;
      total.expectedDebit += row.debit;
      total.expectedCredit += row.credit;
      const id = resolve(row)?.accountId;
      if (!id || !accounts.has(id)) {
        unmapped.add(row.account);
        continue;
      }
      total.accountIds.add(id);
      openings.set(id, (openings.get(id) ?? 0n) + row.opening);
      if (row.subAccount && !details.has(id)) details.set(id, new Map());
    }
  }
  for (const { entry, sourceAccounts } of entries) {
    entry.lines.forEach((line, index) => {
      const total = get(sourceAccounts[index]!);
      total.inJournal = true;
      total[line.side] += line.amount;
      total.accountIds.add(line.accountId);
      // Net of returns: 売上 is a credit, 仕入 a debit.
      const tax = taxTotals.get(line.taxCategoryCode) ?? { amount: 0n, taxAmount: 0n };
      const normal =
        getTaxCategory(line.taxCategoryCode)?.direction === "sales" ? "credit" : "debit";
      const sign = line.side === normal ? 1n : -1n;
      tax.amount += sign * line.amount;
      tax.taxAmount += sign * line.taxAmount;
      taxTotals.set(line.taxCategoryCode, tax);
    });
  }
  const differences = [];
  const onlyInTable: string[] = [];
  const onlyInJournal: string[] = [];
  for (const [account, total] of totals) {
    if (!total.inTable) onlyInJournal.push(account);
    // An account that only carries its opening balance (資本金 …) has no entries to look for.
    if (!total.inJournal && total.moved) onlyInTable.push(account);
    const sides = new Set(
      Array.from(total.accountIds, (id) => {
        const target = accounts.get(id);
        return target && normalSide(target.kind);
      }),
    );
    if (sides.size !== 1 || sides.has(undefined)) {
      unmapped.add(account);
      continue;
    }
    const change = sides.has("debit") ? total.debit - total.credit : total.credit - total.debit;
    const debit = total.debit - total.expectedDebit;
    const credit = total.credit - total.expectedCredit;
    const closing = total.opening + change - total.closing;
    if (debit || credit || closing) differences.push({ account, debit, credit, closing });
  }
  for (const row of tables.flat()) {
    const target = resolve(row);
    if (!row.isTotal && target && details.has(target.accountId))
      addDetail({ ...target, amount: row.opening }, 0);
  }
  for (const item of openingBalances) {
    ledger.set(item.accountId, (ledger.get(item.accountId) ?? 0n) + item.amount);
    if (details.has(item.accountId)) addDetail(item, 1);
  }
  const openingDetails = Array.from(details, ([accountId, rows]) =>
    Array.from(rows, ([key, [table, book]]) => {
      const [subAccountId, partnerId] = JSON.parse(key) as [string | null, string | null];
      return { accountId, subAccountId, partnerId, table, book };
    }),
  )
    .flat()
    .filter((row) => row.table !== row.book);
  const openingDifferences = [];
  for (const accountId of new Set([...openings.keys(), ...ledger.keys()])) {
    const difference = (ledger.get(accountId) ?? 0n) - (openings.get(accountId) ?? 0n);
    if (difference) openingDifferences.push({ accountId, difference });
  }
  const matched =
    tables.length > 0 &&
    totals.size > 0 &&
    unmapped.size === 0 &&
    ![differences, openingDifferences, openingDetails, onlyInTable, onlyInJournal].some(
      (list) => list.length,
    );
  return {
    matched,
    differences,
    openingDifferences,
    openingDetails,
    onlyInTable,
    onlyInJournal,
    unmapped: [...unmapped],
    taxTotals,
  };
}
