import type { Money } from "@niho-finance/ledger";
import { shiftYearMonth, type YearMonth } from "./month";
import { findKenpoTable, findPensionTable } from "./registry";
import { PayrollTableMissingError } from "./errors";
import { determineStandardRemuneration, type StandardRemuneration } from "./social-insurance";

export interface MonthlyRemuneration {
  month: YearMonth;
  fixed: Money | null;
  total: Money;
  baseDays: number | null;
  health: Money;
  pension: Money;
  prorated: boolean;
}

export function filingGrade(effective: YearMonth, amount: Money, prefecture: string | null) {
  if (!prefecture) return null;
  try {
    return determineStandardRemuneration(
      {
        kenpo: findKenpoTable(effective, prefecture),
        pension: findPensionTable(effective),
      },
      amount,
    );
  } catch (error) {
    if (!(error instanceof PayrollTableMissingError)) throw error;
    return null;
  }
}

function gradeMovement(
  before: StandardRemuneration,
  after: StandardRemuneration,
  direction: bigint,
) {
  return (
    BigInt(after.health.grade - before.health.grade) * direction >= 2n ||
    BigInt(after.pension.grade - before.pension.grade) * direction >= 2n
  );
}

export function payRevisionCandidate(
  month: YearMonth,
  rows: readonly MonthlyRemuneration[],
  prefecture: string | null,
) {
  const [prior, first, middle, last] = [-3, -2, -1, 0].map((offset) =>
    rows.find((row) => row.month === shiftYearMonth(month, offset)),
  );
  if (
    !prior ||
    !first ||
    !middle ||
    !last ||
    first.fixed === null ||
    prior.fixed === null ||
    prior.fixed === first.fixed
  ) {
    return null;
  }
  if (
    [first, middle, last].some(
      ({ baseDays, prorated }) => prorated || (baseDays !== null && baseDays < 17),
    ) ||
    [middle, last].some(({ fixed }) => fixed !== first.fixed)
  )
    return null;
  const average = (first.total + middle.total + last.total) / 3n;
  const effective = shiftYearMonth(month, 1);
  const computed = filingGrade(effective, average, prefecture);
  const health = filingGrade(effective, first.health, prefecture);
  const pension = filingGrade(effective, first.pension, prefecture);
  if (!computed || !health || !pension || (first.health === 0n && first.pension === 0n))
    return null;
  const before = {
    health: first.health === 0n ? computed.health : health.health,
    pension: first.pension === 0n ? computed.pension : pension.pension,
  };
  if (!gradeMovement(before, computed, first.fixed > prior.fixed ? 1n : -1n)) return null;
  return {
    month,
    effective,
    average,
    before,
    computed,
    baseDaysMissing: [first, middle, last].some(({ baseDays }) => baseDays === null),
  };
}
