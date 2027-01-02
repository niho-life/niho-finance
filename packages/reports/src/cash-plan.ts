import {
  lastDayOfMonth,
  monthPeriodEnd,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { ReportEntry, ReportLine, ReportFiscalYear } from "./source";
import { firstDayOfMonth, monthsBetween, type MonthRange } from "./period";

export const CASH_PLAN_KINDS = ["sale", "hire", "contract", "once"] as const;
export type CashPlanKind = (typeof CASH_PLAN_KINDS)[number];
export const CASH_PLAN_KIND_LABELS: Record<CashPlanKind, string> = {
  sale: "予定の売上",
  hire: "予定の採用",
  contract: "予定の契約",
  once: "単発の支出・入金",
};

export interface CashPlanAssumption {
  id: string;
  kind: CashPlanKind;
  name: string;
  direction: "in" | "out";
  amount: Money;
  startMonth: string;
  endMonth: string | null;
  growthYen: Money;
  growthBps: number;
  timing: number;
  accountId: string | null;
  segmentId: string | null;
  partnerId: string | null;
  counterparty: string | null;
  insured: boolean;
  settledThrough?: string | null;
}

export interface CashPlanMovement {
  key: string;
  name: string;
  cashMonth: string | null;
  profitMonth: string | null;
  amount: Money;
  profit: Money;
  accountId: string | null;
  segmentId: string | null;
  assumptionId: string | null;
  /** The side of the profit view for a posted line (its account decides). Without it, the sign does. */
  side?: "income" | "expense";
  sourceHref?: string;
  layer?: "order" | "recurring" | "prospect" | "orderCost";
  item?: {
    id: string;
    label: string;
    counterparty: string | null;
    date: CalendarDate | null;
    href: string;
    note?: "overdue";
  };
}

/** A cancelled sale lowers the sales and a refund lowers the costs, instead of moving to the other side. */
export function isPlanIncome(move: Pick<CashPlanMovement, "side" | "profit">) {
  return move.side ? move.side === "income" : move.profit >= 0n;
}

export function cashPlanMonths(start: CalendarDate, count = 12): MonthRange[] {
  const first = firstDayOfMonth(start);
  return monthsBetween(first, monthPeriodEnd(first, count));
}

export function shiftPlanMonth(key: string, count: number): string {
  const [year, month] = key.split("-").map(Number);
  if (year === undefined || month === undefined || !Number.isInteger(count))
    throw new Error("Invalid plan month");
  const index = year * 12 + month - 1 + count;
  return lastDayOfMonth(Math.floor(index / 12), (index % 12) + 1).slice(0, 7);
}

export function cashPlanAssumptionMovements(
  assumptions: readonly CashPlanAssumption[],
  bounds: { from: string; to: string },
  employerCost: (line: CashPlanAssumption, salary: Money) => Money,
  employerAccountId: string | null = null,
): CashPlanMovement[] {
  return assumptions.flatMap((line) => {
    const end = line.kind === "once" ? line.startMonth : (line.endMonth ?? bounds.to);
    const movements: CashPlanMovement[] = [];
    let monthly = line.amount;
    for (
      let month = line.startMonth;
      month <= end && month <= bounds.to;
      month = shiftPlanMonth(month, 1)
    ) {
      const cashMonth = shiftPlanMonth(month, line.timing);
      if (month >= bounds.from || (cashMonth >= bounds.from && cashMonth <= bounds.to)) {
        const cost = line.kind === "hire" && monthly > 0n ? employerCost(line, monthly) : 0n;
        const amount = monthly * (line.direction === "in" ? 1n : -1n);
        movements.push({
          key: `manual:${line.id}`,
          name: line.name,
          cashMonth,
          profitMonth: month,
          amount,
          profit: amount,
          accountId: line.accountId,
          segmentId: line.segmentId,
          assumptionId: line.id,
        });
        if (cost > 0n) {
          movements.push({
            key: `manual:${line.id}:employer`,
            name: `${line.name}（会社負担の保険料）`,
            cashMonth,
            profitMonth: month,
            amount: -cost,
            profit: -cost,
            accountId: employerAccountId,
            segmentId: line.segmentId,
            assumptionId: line.id,
          });
        }
      }
      const increased = (monthly * BigInt(10_000 + line.growthBps)) / 10_000n + line.growthYen;
      monthly = increased < 0n ? 0n : increased;
    }
    return movements;
  });
}

/** Consume each month's posted amounts once, in the saved order of the assumptions. */
export function remainingAssumptionMovements(
  movements: readonly CashPlanMovement[],
  assumptions: readonly CashPlanAssumption[],
  source: {
    entries: readonly (Pick<ReportEntry, "kind" | "entryDate"> & {
      lines: readonly Pick<
        ReportLine,
        "accountId" | "side" | "amount" | "segmentId" | "partnerId"
      >[];
    })[];
    fiscalYears: readonly Pick<
      ReportFiscalYear,
      "status" | "startDate" | "endDate" | "lockedThrough"
    >[];
  },
  today: CalendarDate,
): CashPlanMovement[] {
  const lines = new Map(assumptions.map((line) => [line.id, line]));
  const posted = new Map<
    string,
    { segmentId: string | null; partnerId: string | null; amount: Money }[]
  >();
  for (const entry of source.entries) {
    if (entry.kind === "closing") continue;
    for (const line of entry.lines) {
      const key = entry.entryDate.slice(0, 7) + ":" + line.accountId;
      const rows = posted.get(key) ?? [];
      const match = rows.find(
        (row) => row.segmentId === line.segmentId && row.partnerId === line.partnerId,
      );
      const credit = line.side === "credit" ? line.amount : -line.amount;
      if (match) match.amount += credit;
      else rows.push({ segmentId: line.segmentId, partnerId: line.partnerId, amount: credit });
      posted.set(key, rows);
    }
  }
  return movements.map((move) => {
    const line = lines.get(move.assumptionId ?? "");
    const month = move.profitMonth;
    if (!line || !month || line.kind === "hire" || month > today.slice(0, 7)) return move;
    const closed = source.fiscalYears.some(
      (year) =>
        year.startDate.slice(0, 7) <= month &&
        (year.status === "closed" ? year.endDate : (year.lockedThrough ?? "")) >=
          monthPeriodEnd(`${month}-01` as CalendarDate, 1),
    );
    if (closed || (line.settledThrough && month <= line.settledThrough))
      return { ...move, amount: 0n, profit: 0n };
    if (!line.accountId || (line.direction === "in" && !line.partnerId) || move.profit === 0n)
      return move;
    const rows = (posted.get(month + ":" + line.accountId) ?? []).filter(
      (row) =>
        (!line.segmentId || row.segmentId === line.segmentId) &&
        (line.direction === "out" || row.partnerId === line.partnerId),
    );
    const sign = line.direction === "in" ? 1n : -1n;
    const actual = rows.reduce((sum, row) => sum + row.amount * sign, 0n);
    if (actual <= 0n) return move;
    const planned = move.profit * sign;
    const used = actual < planned ? actual : planned;
    let consume = used;
    for (const row of rows) {
      const available = row.amount * sign;
      if (available <= 0n) continue;
      const take = consume < available ? consume : available;
      row.amount -= take * sign;
      consume -= take;
    }
    const profit = move.profit - used * sign;
    return { ...move, profit, amount: (move.amount * profit) / move.profit };
  });
}

export interface CashPlanClosedMonth {
  opening: Money;
  actual: Money;
  previousPlan: Money | null;
  cashIn?: Money;
  cashOut?: Money;
}

export function buildCashPlan(
  start: CalendarDate,
  today: CalendarDate,
  openingCash: Money,
  movements: readonly CashPlanMovement[],
  closed: ReadonlyMap<string, CashPlanClosedMonth>,
  monthCount = 12,
) {
  const months = cashPlanMonths(start, monthCount);
  const values = new Map<
    string,
    { cashIn: Money; cashOut: Money; income: Money; expense: Money }
  >();
  const rowFor = (month: string) => {
    const value = values.get(month) ?? { cashIn: 0n, cashOut: 0n, income: 0n, expense: 0n };
    values.set(month, value);
    return value;
  };
  for (const move of movements) {
    if (move.cashMonth && move.cashMonth >= today.slice(0, 7)) {
      const cell = rowFor(move.cashMonth);
      if (move.amount >= 0n) cell.cashIn += move.amount;
      else cell.cashOut -= move.amount;
    }
    if (move.profitMonth) {
      const cell = rowFor(move.profitMonth);
      if (isPlanIncome(move)) cell.income += move.profit;
      else cell.expense -= move.profit;
    }
  }

  let running = openingCash;
  const columns = months.map((month) => {
    const actual = closed.get(month.key);
    const value = rowFor(month.key);
    const historical = month.to < today;
    const opening = actual ? actual.opening : historical ? null : running;
    const closing = actual
      ? actual.actual
      : opening === null
        ? null
        : opening + value.cashIn - value.cashOut;
    if (!historical && closing !== null) running = closing;
    return {
      ...month,
      ...value,
      cashIn: actual?.cashIn ?? value.cashIn,
      cashOut: actual?.cashOut ?? value.cashOut,
      opening,
      closing,
      profit: value.income - value.expense,
      actual: actual !== undefined,
      difference:
        actual && actual.previousPlan !== null ? actual.actual - actual.previousPlan : null,
    };
  });
  const planned = columns.filter((month) => month.closing !== null && !month.actual);
  const lowest = planned.reduce<(typeof planned)[number] | null>(
    (min, month) =>
      min && min.closing !== null && (month.closing ?? 0n) >= min.closing ? min : month,
    null,
  );
  return {
    columns,
    movements,
    lowest,
    final: columns.at(-1)?.closing ?? null,
    firstNegative: planned.find((month) => (month.closing ?? 0n) < 0n) ?? null,
  };
}

export type CashPlanReport = ReturnType<typeof buildCashPlan>;

/** The last date the automatic inputs must cover for a plan. */
export function cashPlanEnd(start: CalendarDate, monthCount = 12): CalendarDate {
  return monthPeriodEnd(firstDayOfMonth(start), monthCount);
}
