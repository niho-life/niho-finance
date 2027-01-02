import { daysBetween, type CalendarDate, type Money } from "@niho-finance/ledger";
import { partnerOfLine } from "./breakdown";
import { indexSource, type ReportSource } from "./source";

export type AgingSide = "receivable" | "payable";
export const AGING_LABELS: Record<AgingSide, string> = {
  receivable: "売掛金・未収",
  payable: "買掛金・未払",
};
export const AGING_BUCKET_LABELS = [
  "期日前",
  "1〜30日",
  "31〜60日",
  "61〜90日",
  "91日以上",
] as const;

export interface AgingTrade {
  entryId: string;
  title: string;
  dueDate: CalendarDate;
  href: string;
  carried?: {
    accountId: string;
    partnerId: string;
    date: CalendarDate;
    /** The last day whose balance includes the trade. The opening entry itself always counts. */
    cutoff: CalendarDate;
    /** The first day of the books that shows the trade. */
    from: CalendarDate;
    amount: Money;
  };
  payments: readonly { entryId: string; amount?: Money }[];
}

interface LedgerMovement {
  id: string;
  href?: string;
  entryId: string;
  accountId: string;
  partnerId: string | null;
  date: CalendarDate;
  description: string;
  amount: Money;
}

export interface AgingItem {
  entryId: string;
  accountId: string;
  title: string;
  date: CalendarDate;
  dueDate: CalendarDate;
  amount: Money;
  href: string;
}

export interface AgingPartner {
  id: string | null;
  name: string;
  total: Money;
  overdue: Money;
  unknown: Money;
  buckets: [Money, Money, Money, Money, Money];
  lastPayment: CalendarDate | null;
  items: AgingItem[];
  unresolved: LedgerMovement[];
}

export function buildAgingReport(
  source: ReportSource,
  side: AgingSide,
  asOf: CalendarDate,
  trades: readonly AgingTrade[],
) {
  const index = indexSource(source);
  const matchesAccount =
    side === "receivable"
      ? (code: string, name: string) =>
          ["1200", "1250"].includes(code) || ["売掛金", "未収金", "未収入金"].includes(name)
      : (code: string, name: string) =>
          ["2000", "2100"].includes(code) || ["買掛金", "未払金"].includes(name);
  const carriedAccounts = new Set(
    trades.flatMap((trade) =>
      trade.carried && trade.carried.from <= asOf ? [trade.carried.accountId] : [],
    ),
  );
  const accounts = source.accounts.filter(
    ({ id, code, name }) => carriedAccounts.has(id) || matchesAccount(code, name),
  );
  const accountIds = new Set(accounts.map(({ id }) => id));
  const groups = new Map<string | null, AgingPartner>();
  const movements = new Map<string, LedgerMovement[]>();
  const reversed = new Map<string, string>();
  const entries = new Map(index.entries.map((entry) => [entry.id, entry]));
  function groupOf(id: string | null) {
    const existing = groups.get(id);
    if (existing) return existing;
    const next: AgingPartner = {
      id,
      name: id ? (index.partnersById.get(id)?.name ?? "取引先なし") : "取引先なし",
      total: 0n,
      overdue: 0n,
      unknown: 0n,
      buckets: [0n, 0n, 0n, 0n, 0n],
      lastPayment: null,
      items: [],
      unresolved: [],
    };
    groups.set(id, next);
    return next;
  }
  for (const entry of index.entries) {
    if (entry.entryDate > asOf) break;
    if (entry.reversalOfId) reversed.set(entry.reversalOfId, entry.id);
    for (const line of entry.lines) {
      if (!accountIds.has(line.accountId)) continue;
      const partnerId = partnerOfLine(entry, line, index, { fromOtherLines: false });
      const increases = line.side === (side === "receivable" ? "debit" : "credit");
      const amount = increases ? line.amount : -line.amount;
      const rows = movements.get(entry.id) ?? [];
      rows.push({
        id: `${entry.id}:${line.lineNo}`,
        entryId: entry.id,
        accountId: line.accountId,
        partnerId,
        date: entry.entryDate,
        description: entry.description,
        amount,
      });
      movements.set(entry.id, rows);
      groupOf(partnerId).total += amount;
    }
  }

  const reconciled = new Set<string>();
  const carriedTrades: AgingTrade[] = [];
  for (const trade of trades) {
    if (trade.carried) {
      if (trade.carried.from > asOf) continue;
      carriedTrades.push(trade);
    }
    if (reconciled.has(trade.entryId)) continue;
    const registration = trade.carried ? [trade.carried] : (movements.get(trade.entryId) ?? []);
    const first = registration[0];
    // A manually split debt across partners stays in the ledger difference for each partner.
    if (!first || registration.some((row) => row.partnerId !== first.partnerId)) continue;
    const opposite = !trade.carried && reversed.get(trade.entryId);
    if (opposite) continue;
    const group = groupOf(first.partnerId);
    let remaining = registration.reduce((sum, row) => sum + row.amount, 0n);
    if (!trade.carried) reconciled.add(trade.entryId);
    for (const payment of trade.payments) {
      const paymentRows = (movements.get(payment.entryId) ?? []).filter(
        (row) => row.accountId === first.accountId && row.partnerId === group.id,
      );
      const entry = entries.get(payment.entryId);
      if (!entry || entry.entryDate > asOf || !paymentRows.length) continue;
      reconciled.add(payment.entryId);
      const paymentReversal = reversed.get(payment.entryId);
      if (paymentReversal) {
        reconciled.add(paymentReversal);
        continue;
      }
      const amount = payment.amount ?? -paymentRows.reduce((sum, row) => sum + row.amount, 0n);
      if (amount <= 0n) continue;
      remaining -= amount;
      if (group.lastPayment === null || group.lastPayment < entry.entryDate)
        group.lastPayment = entry.entryDate;
    }
    if (remaining <= 0n) continue;
    const late = daysBetween(trade.dueDate, asOf);
    const bucket = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
    group.buckets[bucket] += remaining;
    if (late > 0) group.overdue += remaining;
    group.items.push({
      entryId: trade.entryId,
      accountId: first.accountId,
      title: trade.title,
      date: first.date,
      dueDate: trade.dueDate,
      amount: remaining,
      href: trade.href,
    });
  }
  for (const [id, rows] of movements) {
    if (reconciled.has(id)) continue;
    for (const row of rows) groupOf(row.partnerId).unresolved.push(row);
  }
  const isOpening = (id: string) => {
    const entry = entries.get(id);
    return (
      entry?.kind === "opening" ||
      (!!entry?.reversalOfId && entries.get(entry.reversalOfId)?.kind === "opening")
    );
  };
  // Only the net unexplained balance at the cutoff can fund a carried trade.
  // Keep each movement linked to its original journal and transfer the partner total too.
  for (const trade of carriedTrades) {
    const carried = trade.carried!;
    const target = groupOf(carried.partnerId);
    let needed = carried.amount;
    for (const group of [target, groupOf(null)]) {
      const matching = group.unresolved.filter(
        (row) =>
          row.accountId === carried.accountId &&
          (row.date <= carried.cutoff || isOpening(row.entryId)),
      );
      const available = matching.reduce((sum, row) => sum + row.amount, 0n);
      if (group === target && available < 0n) {
        // A credit already assigned to the partner is part of the amount left to explain.
        needed -= available;
        for (const row of matching) row.amount = 0n;
      }
      if (available <= 0n) continue;
      const applied = available < needed ? available : needed;
      let left = applied;
      for (const row of matching) {
        if (row.amount <= 0n) continue;
        const used = row.amount < left ? row.amount : left;
        row.amount -= used;
        left -= used;
        if (!left) break;
      }
      needed -= applied;
      if (group !== target) {
        group.total -= applied;
        target.total += applied;
      }
      if (!needed) break;
    }
    // An opening correction can leave less than the amount already carried.
    if (needed > 0n)
      target.unresolved.push({
        id: trade.entryId,
        entryId: trade.entryId,
        href: trade.href,
        accountId: carried.accountId,
        partnerId: carried.partnerId,
        date: carried.from,
        description: trade.title,
        amount: -needed,
      });
  }
  for (const row of groups.values()) {
    row.unresolved = row.unresolved.filter((item) => item.amount !== 0n);
    row.unknown = row.total - row.buckets.reduce((sum, amount) => sum + amount, 0n);
    row.items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date));
  }
  function hasAccountBalance(group: AgingPartner) {
    const totals = new Map<string, Money>();
    for (const row of group.unresolved)
      totals.set(row.accountId, (totals.get(row.accountId) ?? 0n) + row.amount);
    return [...totals.values()].some((value) => value !== 0n);
  }
  const rows = [...groups.values()]
    .filter(
      (group) =>
        group.total !== 0n ||
        group.items.length > 0 ||
        (carriedTrades.length > 0 && hasAccountBalance(group)),
    )
    .sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : a.name.localeCompare(b.name, "ja")));
  return {
    rows,
    accounts,
    side,
    asOf,
    total: rows.reduce((sum, group) => sum + group.total, 0n),
    overdue: rows.reduce((sum, group) => sum + group.overdue, 0n),
    oldest: rows.reduce((sum, group) => sum + group.buckets[4], 0n),
    unknown: rows.reduce((sum, group) => sum + group.unknown, 0n),
  };
}
