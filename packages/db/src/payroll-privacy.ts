// Other modules spread `payrollEntrySelect` while they load, so this one imports none of them:
// an import cycle would leave it undefined and stop the app from starting.
import { paymentCategoryOfRuleKey } from "@niho-finance/payroll";
import type { Db } from "./audit";
import type { CalendarItem, Prisma } from "./prisma";

export interface PayrollVisibility {
  payrollDetail?: boolean;
}

export const payrollEntryWhere = { sourceKind: "payroll" } satisfies Prisma.JournalEntryWhereInput;

export function isPayrollEntry(entry: Pick<Entry, "sourceKind"> | null) {
  return entry?.sourceKind === payrollEntryWhere.sourceKind;
}

export const payrollEntrySelect = {
  id: true,
  sourceKind: true,
  sourceId: true,
  reversalOfId: true,
  reversalOf: { select: { no: true } },
} as const;

/**
 * A payment deadline a pay run added (22 §7.1): no fiscal year, a `payroll.` rule key of a payment.
 * The 賞与支払届 a bonus run adds (`payroll.bonus_report.*`, §10.4) is a filing: completed here.
 */
export function isPayrollCalendarItem(
  row: Pick<CalendarItem, "fiscalYearId" | "ruleKey">,
): boolean {
  return row.fiscalYearId === null && paymentCategoryOfRuleKey(row.ruleKey ?? "") !== null;
}

type Entry = {
  id: string;
  sourceKind: string;
  sourceId: string | null;
  reversalOfId: string | null;
  reversalOf: { no: number } | null;
};

type Sources = {
  runs: Map<string, string>;
  payments: Set<string>;
  settlements: Map<string, string | null>;
  retirements: Map<string, string>;
};

async function loadSources(db: Db, entries: readonly Entry[]): Promise<Sources> {
  const ids = [...new Set(entries.flatMap((entry) => (entry.sourceId ? [entry.sourceId] : [])))];
  const where = { id: { in: ids } };
  const select = { id: true, payEntryId: true, employerEntryId: true };
  const [monthly, bonuses, payments, settlements, retirements] = await Promise.all([
    db.payrollRun.findMany({ where, select }),
    db.payrollBonusRun.findMany({ where, select }),
    db.calendarItem.findMany({ where, select: { id: true, ruleKey: true, fiscalYearId: true } }),
    db.payrollYearEnd.findMany({ where, select: { id: true, settlementEntryId: true } }),
    db.retirementPayment.findMany({ where, select: { id: true, journalEntryId: true } }),
  ]);
  const runs = new Map<string, string>();
  for (const run of [...monthly, ...bonuses]) {
    runs.set(run.payEntryId, run.id);
    if (run.employerEntryId) runs.set(run.employerEntryId, run.id);
  }
  return {
    runs,
    payments: new Set(payments.filter(isPayrollCalendarItem).map((row) => row.id)),
    settlements: new Map(settlements.map((row) => [row.id, row.settlementEntryId])),
    retirements: new Map(retirements.map((row) => [row.id, row.journalEntryId])),
  };
}

/** Reversals inherit the source. Only positively identified company totals keep their text. */
export function redactPayrollEntry(entry: Entry, sources: Sources): string | null {
  if (!isPayrollEntry(entry)) return null;
  const id = entry.reversalOfId ?? entry.id;
  const source = entry.sourceId;
  if (source && (sources.runs.get(id) === source || sources.payments.has(source))) return null;
  const label = source?.startsWith("payout:")
    ? "給与の支払"
    : source && sources.settlements.get(source) === id
      ? "年末調整の精算"
      : source && sources.retirements.get(source) === id
        ? "退職手当"
        : "給与の仕訳";
  return entry.reversalOf ? `取消 No.${entry.reversalOf.no}: ${label}` : label;
}

export async function payrollRedactions(
  db: Db,
  entries: readonly Entry[],
  options: PayrollVisibility,
) {
  const labels = new Map<string, string>();
  if (options.payrollDetail) return labels;
  const payroll = entries.filter(isPayrollEntry);
  if (!payroll.length) return labels;
  const sources = await loadSources(db, payroll);
  for (const row of payroll) {
    const label = redactPayrollEntry(row, sources);
    if (label) labels.set(row.id, label);
  }
  return labels;
}

export async function payrollSearchScope(db: Db, options: PayrollVisibility) {
  if (options.payrollDetail) return { visible: undefined, labels: new Map<string, string>() };
  const entries = await db.journalEntry.findMany({
    where: payrollEntryWhere,
    select: payrollEntrySelect,
  });
  const labels = await payrollRedactions(db, entries, options);
  return {
    visible: entries.filter((entry) => !labels.has(entry.id)).map((entry) => entry.id),
    labels,
  };
}

export function isPayrollPayable({
  row,
}: {
  row: {
    payableEntry: { sourceKind: string } | null;
    links: {
      journalEntry: { sourceKind: string } | null;
      walletTransaction: { journalEntry: { sourceKind: string } | null } | null;
    }[];
  };
}) {
  return (
    isPayrollEntry(row.payableEntry) ||
    row.links.some((link) =>
      isPayrollEntry(link.journalEntry ?? link.walletTransaction?.journalEntry ?? null),
    )
  );
}
