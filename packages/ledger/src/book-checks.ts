import { corporateTaxDueDate } from "./corporate-tax";
import { daysBetween, type CalendarDate } from "./date";
import { SMALL_ASSET_LIMIT, SUPPLIES_EXPENSE_CODE } from "./depreciation";
import { isFoodTaxCategory, isReducedTaxCategory, NEWSPAPER_ACCOUNT_CODE } from "./food-tax";
import { FOOD_RATE_PERIOD, getTaxCategory } from "./tax-categories";
import type { Money } from "./money";
import type { EntryKind, Side } from "./types";

export const BOOK_CHECK_LABELS = {
  cash: "現金・預金のマイナス残高",
  advances: "30 日を超えた仮払金・仮受金・立替金",
  tax: "科目と税区分の組み合わせ",
  partner: "取引先のない売掛金・買掛金",
  supplies: "10 万円以上の消耗品費",
  negativeCustody: "預り金・立替金のマイナス残高",
  officerBalance: "役員との貸し借りの残高",
  registrationTax: "登録番号と税区分の食い違い",
  foodTax: "取引日と飲食料品の税率の食い違い",
  previousYearOpen: "前期の締め忘れ",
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
  /** The date of the entry this one replaces (訂正). */
  replacesDate?: CalendarDate | null;
  registration?: "registered" | "not_registered" | "unknown";
}

export interface BookCheckFinding {
  kind: BookCheckKind;
  key: string;
  entryId: string | null;
  date: CalendarDate;
  title: string;
  detail?: string;
  destination?:
    | { type: "ledger"; accountId: string; subAccountId: string | null }
    | { type: "closing"; year: number }
    | { type: "transaction" };
  help?: string;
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

interface BookCheckYear {
  id: string;
  no: number;
  endDate: CalendarDate;
  status: string;
}

export interface BookCheckContext {
  today?: CalendarDate;
  year?: BookCheckYear;
  previous?: BookCheckYear;
  ending?: BookCheckYear;
}

function balanceChecks(
  lines: readonly BookCheckLine[],
  date: CalendarDate,
  atYearEnd: boolean,
): BookCheckFinding[] {
  const balances = new Map<
    string,
    { kind: "negativeCustody" | "officerBalance"; line: BookCheckLine; amount: Money }
  >();
  for (const line of lines) {
    const deposit = line.accountCode === "2300" || line.accountName === "預り金";
    const advance = line.accountCode === "1350" || line.accountName === "立替金";
    const borrowing = line.accountCode === "2400" || line.accountName === "役員借入金";
    const loan = line.accountName === "役員貸付金";
    if (!deposit && !advance && !(atYearEnd && (borrowing || loan))) continue;
    const kind = deposit || advance ? "negativeCustody" : "officerBalance";
    const sub = kind === "negativeCustody" ? line.subAccountId : null;
    const key = JSON.stringify([line.accountId, sub]);
    // Both the original and reversal are needed for the as-of balance, even across months.
    const signed =
      line.side === (deposit || borrowing ? "credit" : "debit") ? line.amount : -line.amount;
    balances.set(key, { kind, line, amount: (balances.get(key)?.amount ?? 0n) + signed });
  }
  return [...balances.entries()].flatMap(([key, { kind, line, amount }]) => {
    if (kind === "negativeCustody" ? amount >= 0n : amount === 0n) return [];
    const sub = kind === "negativeCustody" ? line.subAccountId : null;
    return [
      {
        kind,
        key: JSON.stringify([key, date, line.id, amount.toString()]),
        entryId: line.entryId,
        date,
        title: sub ? balanceLabel(line) : line.accountName,
        amount,
        destination: { type: "ledger", accountId: line.accountId, subAccountId: sub },
        ...(line.accountName === "役員貸付金" ? { help: "利息の計上を確かめる" } : {}),
      },
    ];
  });
}

/**
 * 8%（軽減） while food and drink are at 1%, and 1% afterwards (02 §3). A newspaper subscription stays
 * at 8%; a return, and the correction of an entry dated under the other rate, keep that rate.
 */
function foodRateDiffers(line: BookCheckLine): boolean {
  const direction = getTaxCategory(line.tax)?.direction;
  if (direction === (line.side === "debit" ? "sales" : "purchase")) return false;
  const inPeriod = (date: CalendarDate) =>
    FOOD_RATE_PERIOD.from <= date && date <= FOOD_RATE_PERIOD.to;
  if (inPeriod(line.date)) {
    return (
      isReducedTaxCategory(line.tax) &&
      line.accountCode !== NEWSPAPER_ACCOUNT_CODE &&
      !(line.replacesDate && line.replacesDate < FOOD_RATE_PERIOD.from)
    );
  }
  return (
    isFoodTaxCategory(line.tax) &&
    line.date > FOOD_RATE_PERIOD.to &&
    !(line.replacesDate && inPeriod(line.replacesDate))
  );
}

/** Compute findings from the ledger as of the period end without changing any entries. */
export function findBookChecks(
  input: readonly BookCheckLine[],
  from: CalendarDate,
  to: CalendarDate,
  context: BookCheckContext = {},
) {
  const lines = input
    .filter((line) => line.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
  const findings = [...cashChecks(lines, from), ...advanceChecks(lines, to)];
  const { year, previous, today = to } = context;
  const ending = context.ending ?? year;
  if (today >= to) findings.push(...balanceChecks(lines, to, ending?.endDate === to));
  if (ending && ending.endDate >= from && ending.endDate < to && ending.endDate <= today) {
    findings.push(
      ...balanceChecks(
        lines.filter((line) => line.date <= ending.endDate),
        ending.endDate,
        true,
      ).filter((row) => row.kind === "officerBalance"),
    );
  }
  const overdueYear = [year, previous].find(
    (candidate) =>
      candidate &&
      candidate.endDate <= to &&
      candidate.status !== "closed" &&
      today > corporateTaxDueDate(candidate.endDate),
  );
  if (overdueYear) {
    findings.push({
      kind: "previousYearOpen",
      key: overdueYear.id,
      entryId: null,
      date: corporateTaxDueDate(overdueYear.endDate),
      title: `第 ${overdueYear.no} 期の決算`,
      amount: 0n,
      destination: { type: "closing", year: overdueYear.no },
    });
  }
  const registrationChecks = new Map<string, BookCheckFinding>();
  const foodChecks = new Map<string, BookCheckFinding>();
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
    if (
      line.date >= "2023-10-01" &&
      (line.tax === "purchase_10" || line.tax === "purchase_8r" || line.tax === "purchase_1r") &&
      line.registration === "not_registered"
    ) {
      const item = registrationChecks.get(line.entryId);
      registrationChecks.set(line.entryId, {
        ...finding("registrationTax", line, (item?.amount ?? 0n) + line.amount),
        key: line.entryId,
        ...(recorded ? { detail: recorded.name } : {}),
        destination: { type: "transaction" },
      });
    }
    if (foodRateDiffers(line)) {
      const item = foodChecks.get(line.entryId);
      foodChecks.set(line.entryId, {
        ...finding("foodTax", line, (item?.amount ?? 0n) + line.amount),
        key: line.entryId,
        detail: `${line.accountName} · ${recorded?.name ?? ""}`,
        destination: { type: "transaction" },
      });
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
  findings.push(...registrationChecks.values(), ...foodChecks.values());
  return findings.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
}
