import {
  addDays,
  firstFiscalYear,
  daysBetween,
  monthPeriodEnd,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import type { CashflowEvent, CashflowForecast } from "./cashflow-forecast";
import type { CsvCell } from "./csv";
import { firstDayOfMonth, monthsBetween, type MonthRange } from "./period";
import {
  indexSource,
  requireAccount,
  isPersonnelRole,
  type ReportAccount,
  type ReportEntry,
  type ReportSource,
  type SourceIndex,
} from "./source";

export const CASHFLOW_CATEGORIES = ["operating", "investing", "financing", "other"] as const;
export type CashflowCategory = (typeof CASHFLOW_CATEGORIES)[number];

export const CASHFLOW_CATEGORY_LABELS: Record<CashflowCategory, string> = {
  operating: "営業",
  investing: "投資",
  financing: "財務",
  other: "その他",
};

const LINES = [
  { key: "sales", label: "売上の入金", category: "operating" },
  { key: "expenses", label: "経費", category: "operating" },
  { key: "payroll", label: "給与・賞与", category: "operating" },
  { key: "contracts", label: "業務委託の契約", category: "operating" },
  { key: "tax", label: "税金・社会保険", category: "operating" },
  { key: "operating", label: "その他の営業取引", category: "operating" },
  { key: "investing", label: "設備・資産", category: "investing" },
  { key: "financing", label: "借入・返済など", category: "financing" },
  { key: "other", label: "その他", category: "other" },
] as const satisfies readonly { key: string; label: string; category: CashflowCategory }[];

type Line = (typeof LINES)[number]["key"];
interface Movement {
  line: Line;
  amount: Money;
}

export interface CashflowMonth extends MonthRange {
  kind: "actual" | "planned";
  opening: Money;
  closing: Money;
  movements: Movement[];
  events: CashflowEvent[];
}

export interface MonthlyCashflow {
  columns: CashflowMonth[];
  rows: { key: string; label: string; category: CashflowCategory | null; values: Money[] }[];
}

function lineFor(account: ReportAccount): Line {
  if (account.cashflowCategory && account.cashflowCategory !== "operating")
    return account.cashflowCategory;
  if (["1400", "2120", "2130", "2300", "2310", "5440", "8000"].includes(account.code)) return "tax";
  if (account.planningRole === "employer_insurance") return "tax";
  if (isPersonnelRole(account.planningRole)) return "payroll";
  if (account.group === "sales" || ["1200", "1250", "2200"].includes(account.code)) return "sales";
  if (account.kind === "expense" || ["2000", "2100", "2110", "1300"].includes(account.code))
    return "expenses";
  if (account.cashflowCategory === "operating" || account.kind === "revenue") return "operating";
  if (account.kind === "equity" || ["2400", "2500", "2600"].includes(account.code))
    return "financing";
  if (account.group === "fixed_assets" || account.group === "deferred_assets") return "investing";
  return "other";
}

function cashChangeOfEntry(entry: ReportEntry, index: SourceIndex): Money {
  return entry.lines.reduce((net, line) => {
    if (!requireAccount(index, line.accountId).isCashLike) return net;
    return net + (line.side === "debit" ? line.amount : -line.amount);
  }, 0n);
}

function entryMovements(entry: ReportEntry, index: SourceIndex): Movement[] {
  const cash = cashChangeOfEntry(entry, index);
  if (cash === 0n) return [];
  // Opposite non-cash lines offset each other before the cash movement is classified.
  const totals = new Map<Line, Money>();
  for (const line of entry.lines) {
    const account = requireAccount(index, line.accountId);
    if (account.isCashLike) continue;
    const kind = lineFor(account);
    const amount = line.side === "credit" ? line.amount : -line.amount;
    totals.set(kind, (totals.get(kind) ?? 0n) + amount);
  }
  const sign = cash > 0n ? 1n : -1n;
  const candidates = Array.from(totals, ([line, amount]) => ({ line, amount })).filter(
    ({ amount }) => amount * sign > 0n,
  );
  const total = candidates.reduce((sum, row) => sum + row.amount * sign, 0n);
  const target = cash * sign;
  let allocated = 0n;
  return candidates
    .map(({ line, amount }, i) => {
      const share =
        i === candidates.length - 1 ? target - allocated : (amount * sign * target) / total;
      allocated += share;
      return { line, amount: share * sign };
    })
    .filter(({ amount }) => amount !== 0n);
}

/** The cutoff for the three planned calendar months, including the partial first month. */
export function monthlyCashflowDays(start: CalendarDate): number {
  return daysBetween(start, monthPeriodEnd(firstDayOfMonth(addDays(start, 1)), 3));
}

export function buildMonthlyCashflow(
  source: ReportSource,
  forecast: CashflowForecast,
  options: { actualFrom?: CalendarDate } = {},
): MonthlyCashflow {
  const { start } = forecast;
  const index = indexSource(source);
  let first = firstDayOfMonth(start);
  for (let month = 0; month < 2; month += 1) first = firstDayOfMonth(addDays(first, -1));
  first = options.actualFrom ?? first;
  const booksStart = firstFiscalYear(source.fiscalYears)?.startDate ?? source.company.foundedOn;
  if (first < booksStart) first = booksStart;

  const plannedThrough = addDays(start, monthlyCashflowDays(start));
  const to = forecast.end < plannedThrough ? forecast.end : plannedThrough;
  const timeline = [
    ...monthsBetween(first, start).map((month) => ({ ...month, kind: "actual" as const })),
    ...monthsBetween(addDays(start, 1), to).map((month) => ({
      ...month,
      kind: "planned" as const,
    })),
  ];
  let running = index.entries
    .filter(
      (entry) =>
        entry.entryDate < first ||
        (entry.entryDate === first && index.carriedOpeningIds.has(entry.id)),
    )
    .reduce((net, entry) => net + cashChangeOfEntry(entry, index), 0n);
  const columns = timeline.map((month): CashflowMonth => {
    const planned = month.kind === "planned";
    const events = planned
      ? forecast.events.filter((event) => event.date >= month.from && event.date <= month.to)
      : [];
    const movements = planned
      ? events.flatMap((event): Movement[] => {
          if (event.amount === null) return [];
          if (event.kind === "entry" && event.entryId) {
            const entry = index.entriesById.get(event.entryId);
            if (entry) return entryMovements(entry, index);
          }
          const account = event.accountId ? requireAccount(index, event.accountId) : undefined;
          const line =
            event.kind === "contract" &&
            account?.kind !== "asset" &&
            (!account?.cashflowCategory || account.cashflowCategory === "operating")
              ? "contracts"
              : account
                ? lineFor(account)
                : (
                    {
                      entry: "other",
                      recurring: "other",
                      deadline: "tax",
                      payable: "expenses",
                      contract: "contracts",
                      receivable: "sales",
                    } as const
                  )[event.kind];
          return [{ line, amount: event.amount }];
        })
      : index.entries
          .filter(
            (entry) =>
              !index.carriedOpeningIds.has(entry.id) &&
              entry.entryDate >= month.from &&
              entry.entryDate <= month.to,
          )
          .flatMap((entry) => entryMovements(entry, index));
    const opening = running;
    running += movements.reduce((sum, movement) => sum + movement.amount, 0n);
    return { ...month, opening, closing: running, movements, events };
  });

  const moneyRows = (incoming: boolean) => {
    const rows = LINES.map(({ key, label, category }) => ({
      key: `${incoming ? "in" : "out"}:${key}`,
      label,
      category,
      values: columns.map((column) =>
        column.movements.reduce((sum, movement) => {
          const amount = incoming ? movement.amount : -movement.amount;
          return movement.line === key && amount > 0n ? sum + amount : sum;
        }, 0n),
      ),
    })).filter((row) => row.values.some((amount) => amount !== 0n));
    return [
      {
        key: incoming ? "in" : "out",
        label: incoming ? "入金" : "出金",
        category: null,
        values: columns.map((_, i) => rows.reduce((sum, row) => sum + (row.values[i] ?? 0n), 0n)),
      },
      ...rows,
    ];
  };
  return {
    columns,
    rows: [
      {
        key: "opening",
        label: "月初の現預金",
        category: null,
        values: columns.map((month) => month.opening),
      },
      ...moneyRows(true),
      ...moneyRows(false),
      {
        key: "closing",
        label: "月末の現預金",
        category: null,
        values: columns.map((month) => month.closing),
      },
    ],
  };
}

export function cashflowMonthLabel(month: CashflowMonth): string {
  return `${month.label} ${month.kind === "actual" ? "実績" : "予定"}`;
}

export function monthlyCashflowCsvRows(report: MonthlyCashflow): CsvCell[][] {
  return [
    ["資金繰り", "実績と予定"],
    ["項目", "区分", ...report.columns.map(cashflowMonthLabel)],
    ...report.rows.map((row) => [
      row.label,
      row.category ? CASHFLOW_CATEGORY_LABELS[row.category] : "",
      ...row.values,
    ]),
  ];
}
