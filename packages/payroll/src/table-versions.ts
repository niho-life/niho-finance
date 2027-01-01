import { PayrollInputError } from "./errors";
import { isYearMonth, yearMonthParts, type YearMonth } from "./month";
import type { PayrollTable } from "./tables";

/**
 * Sorts one kind's versions by start and rejects overlaps. `effectiveTo: null` runs until the
 * next version starts; a stated end must come before the next start.
 */
export function versions<T extends PayrollTable>(tables: readonly T[]): readonly T[] {
  const sorted = [...tables].sort((a, b) =>
    a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0,
  );
  for (let index = 1; index < sorted.length; index++) {
    const previous = sorted[index - 1]!;
    const table = sorted[index]!;
    if (
      table.effectiveFrom === previous.effectiveFrom ||
      (previous.effectiveTo !== null && previous.effectiveTo >= table.effectiveFrom)
    ) {
      throw new RangeError(`${previous.id} and ${table.id} overlap`);
    }
  }
  return sorted;
}

/** The version in force at `when`: the latest one starting on or before it, unless it has ended. */
export function select<T extends PayrollTable>(tables: readonly T[], when: string): T | undefined {
  let chosen: T | undefined;
  for (const table of tables) if (table.effectiveFrom <= when) chosen = table;
  if (!chosen || (chosen.effectiveTo !== null && when > chosen.effectiveTo)) return undefined;
  return chosen;
}

export function checkMonth(premiumMonth: YearMonth): { year: number; month: number } {
  if (!isYearMonth(premiumMonth)) {
    throw new PayrollInputError([
      {
        code: "INVALID_PREMIUM_MONTH",
        field: "premiumMonth",
        message: `対象月「${String(premiumMonth)}」が正しくありません（YYYY-MM）`,
      },
    ]);
  }
  return yearMonthParts(premiumMonth);
}
