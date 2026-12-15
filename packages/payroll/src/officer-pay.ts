import {
  addDays,
  dateParts,
  lastDayOfMonth,
  type CalendarDate,
  type Money,
} from "@niho-finance/ledger";
import { addMonthsClamped } from "./leave";
import { shiftYearMonth, type YearMonth } from "./month";

export const OFFICER_REVISION_REASONS = [
  "regular",
  "extraordinary",
  "deterioration",
  "appointment",
] as const;
export type OfficerRevisionReason = (typeof OFFICER_REVISION_REASONS)[number];
export const OFFICER_REVISION_LABELS: Record<OfficerRevisionReason, string> = {
  regular: "特別な事情はない",
  extraordinary: "役職や職務が大きく変わった（臨時改定事由）",
  deterioration: "業績が悪化して減らす（業績悪化改定事由）",
  appointment: "新任の最初の額",
};

/** A period that starts at midnight includes its first day (民法第 143 条). */
export function fiscalMonthsDeadline(start: CalendarDate, months: number): CalendarDate {
  const target = addMonthsClamped(start, months);
  const { year, month, day } = dateParts(target);
  return day === dateParts(start).day ? addDays(target, -1) : lastDayOfMonth(year, month);
}

export function regularPayRevisionDeadline(start: CalendarDate): CalendarDate {
  return fiscalMonthsDeadline(start, 3);
}

export interface OfficerRevision {
  decisionOn: CalendarDate;
  firstPayMonth: YearMonth;
  amount: Money;
  reason: OfficerRevisionReason;
}

export function reviewOfficerRevision(
  revision: OfficerRevision,
  fiscalStart: CalendarDate,
  before: Money | null,
) {
  const deadline = regularPayRevisionDeadline(fiscalStart);
  if (revision.reason === "appointment")
    return {
      deadline,
      warning: before === null ? null : ("invalid_appointment" as const),
      difference: 0n,
    };
  if (revision.reason === "deterioration" && (before === null || revision.amount >= before)) {
    return { deadline, warning: "deterioration_requires_reduction" as const, difference: 0n };
  }
  if (
    before === null ||
    before === revision.amount ||
    revision.reason === "extraordinary" ||
    revision.reason === "deterioration" ||
    revision.decisionOn <= deadline
  ) {
    return { deadline, warning: null, difference: 0n };
  }
  return {
    deadline,
    warning: "late" as const,
    difference: before > revision.amount ? before - revision.amount : revision.amount - before,
  };
}

export function officerBonusDeadline(input: {
  fiscalStart: CalendarDate;
  dutiesFrom: CalendarDate;
  resolutionOn: CalendarDate | null;
  foundedOn?: CalendarDate | null;
  extraordinaryOn?: CalendarDate | null;
}) {
  const event =
    input.resolutionOn && input.resolutionOn < input.dutiesFrom
      ? input.resolutionOn
      : input.dutiesFrom;
  const eventDeadline = addMonthsClamped(event, 1);
  const fiscalDeadline = fiscalMonthsDeadline(input.fiscalStart, 4);
  const regular = input.foundedOn
    ? addMonthsClamped(input.foundedOn, 2)
    : eventDeadline < fiscalDeadline
      ? eventDeadline
      : fiscalDeadline;
  const possible = addMonthsClamped(input.extraordinaryOn ?? input.dutiesFrom, 1);
  const extraordinary = possible > regular ? possible : regular;
  return { regular, extraordinary, dueDate: input.extraordinaryOn ? extraordinary : regular };
}

export function officerPayPeriods(payments: readonly { month: YearMonth; amount: Money }[]) {
  const ordered = [...payments].sort((a, b) => a.month.localeCompare(b.month));
  const ranges: { from: YearMonth; through: YearMonth; amount: Money }[] = [];
  for (const payment of ordered) {
    const last = ranges.at(-1);
    if (last?.amount === payment.amount && shiftYearMonth(last.through, 1) === payment.month)
      last.through = payment.month;
    else ranges.push({ from: payment.month, through: payment.month, amount: payment.amount });
  }
  return ranges;
}
