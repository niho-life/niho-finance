import { daysBetween, type CalendarDate } from "./date";
import { SMALL_ASSET_LIMIT, SUPPLIES_EXPENSE_CODE } from "./depreciation";
import { getTaxCategory } from "./tax-categories";
import type { Money } from "./money";
import type { EntryKind, Side } from "./types";

export const BOOK_CHECK_LABELS = {
  cash: "現金・預金のマイナス残高",
  advances: "30 日を超えた仮払金・仮受金・立替金",
  tax: "科目と税区分の組み合わせ",
  partner: "取引先のない売掛金・買掛金",
  supplies: "10 万円以上の消耗品費",
} as const;

export type BookCheckKind = keyof typeof BOOK_CHECK_LABELS;

export const BOOK_CHECK_KINDS = Object.keys(BOOK_CHECK_LABELS) as BookCheckKind[];

export interface BookCheckLine {
  id: string;
  entryId: string;
  kind: EntryKind;
  inForce: boolean;
  date: CalendarDate;
  description: string;
  side: Side;
  amount: Money;
  cash: boolean;
  accountId: string;
  accountCode: string;
  accountName: string;
  subAccountId: string | null;
  subAccountName: string | null;
  partnerId: string | null;
  defaultTax: string | null;
  tax: string;
}

export interface BookCheckFinding {
  kind: BookCheckKind;
  key: string;
  entryId: string;
  date: CalendarDate;
  title: string;
  detail?: string;
  amount: Money;
}

function finding(kind: BookCheckKind, line: BookCheckLine, amount = line.amount): BookCheckFinding {
  return {
    kind,
    key: line.id,
    entryId: line.entryId,
    date: line.date,
    title: line.description || line.accountName,
    detail: line.accountName,
    amount,
  };
}

function balanceLabel(line: BookCheckLine): string {
  return line.subAccountName ? `${line.accountName}（${line.subAccountName}）` : line.accountName;
}

function cashChecks(lines: readonly BookCheckLine[], from: CalendarDate): BookCheckFinding[] {
  const groups = new Map<string, BookCheckLine[]>();
  for (const line of lines) {
    if (!line.cash) continue;
    const key = JSON.stringify([line.accountId, line.subAccountId]);
    const group = groups.get(key);
    if (group) group.push(line);
    else groups.set(key, [line]);
  }
  const findings: BookCheckFinding[] = [];
  for (const [key, group] of groups) {
    let balance = 0n;
    let previous: BookCheckLine | undefined;
    const save = (line: BookCheckLine, date: CalendarDate) => {
      if (balance >= 0n) return;
      findings.push({
        kind: "cash",
        key: JSON.stringify([key, date, line.id, balance.toString()]),
        entryId: line.entryId,
        date,
        title: balanceLabel(line),
        amount: balance,
      });
    };
    for (const line of group) {
      if (previous && previous.date !== line.date) {
        if (previous.date >= from) save(previous, previous.date);
        else if (line.date >= from) save(previous, from);
      }
      balance += line.side === "debit" ? line.amount : -line.amount;
      previous = line;
    }
    if (previous) save(previous, previous.date < from ? from : previous.date);
  }
  return findings;
}

function advanceSide(line: BookCheckLine): Side | null {
  if (line.accountName === "仮受金") return "credit";
  if (
    line.accountCode === "1350" ||
    line.accountCode === "1360" ||
    line.accountName === "仮払金" ||
    line.accountName === "立替金"
  )
    return "debit";
  return null;
}

function advanceChecks(lines: readonly BookCheckLine[], to: CalendarDate): BookCheckFinding[] {
  const groups = new Map<
    string,
    { open: { line: BookCheckLine; remaining: Money }[]; excess: Money; first: number }
  >();
  for (const line of lines) {
    const side = advanceSide(line);
    if (!side || !line.inForce) continue;
    const key = JSON.stringify([line.accountId, line.subAccountId, line.partnerId]);
    let group = groups.get(key);
    if (!group) {
      group = { open: [], excess: 0n, first: 0 };
      groups.set(key, group);
    }
    if (line.side === side) {
      const applied = group.excess < line.amount ? group.excess : line.amount;
      group.excess -= applied;
      if (line.amount > applied) group.open.push({ line, remaining: line.amount - applied });
      continue;
    }
    let remaining = line.amount;
    while (remaining > 0n) {
      const item = group.open[group.first];
      if (!item) break;
      const applied = remaining < item.remaining ? remaining : item.remaining;
      item.remaining -= applied;
      remaining -= applied;
      if (item.remaining === 0n) group.first += 1;
    }
    group.excess += remaining;
  }
  return [...groups.values()].flatMap(({ open, first }) =>
    open
      .slice(first)
      .filter(({ line }) => daysBetween(line.date, to) > 30)
      .map(({ line, remaining }) => finding("advances", line, remaining)),
  );
}

/** Compute findings from the ledger as of the period end without changing any entries. */
export function findBookChecks(
  input: readonly BookCheckLine[],
  from: CalendarDate,
  to: CalendarDate,
) {
  const lines = input
    .filter((line) => line.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
  const findings = [...cashChecks(lines, from), ...advanceChecks(lines, to)];
  for (const line of lines) {
    if (line.date < from || !line.inForce || (line.kind !== "normal" && line.kind !== "adjusting"))
      continue;
    const expected = line.defaultTax ? getTaxCategory(line.defaultTax) : null;
    const recorded = getTaxCategory(line.tax);
    if (
      expected &&
      recorded &&
      (expected.kind !== recorded.kind || expected.direction !== recorded.direction)
    ) {
      findings.push({ ...finding("tax", line), detail: `${line.accountName} · ${recorded.name}` });
    }
    const receivable = line.accountCode === "1200" && line.side === "debit";
    const payable = line.accountCode === "2000" && line.side === "credit";
    if (!line.partnerId && (receivable || payable)) findings.push(finding("partner", line));
    if (
      line.accountCode === SUPPLIES_EXPENSE_CODE &&
      line.side === "debit" &&
      line.amount >= SMALL_ASSET_LIMIT
    ) {
      findings.push(finding("supplies", line));
    }
  }
  return findings.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}
