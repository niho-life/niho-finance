import {
  addDays,
  dateParts,
  daysBetween,
  lastDayOfMonth,
  parseCalendarDate,
  type CalendarDate,
} from "./date";
import type { FeeWithholdingKind } from "./master-data";
import { defaultPayableDueDate, type PaymentTerms } from "./payables";

export const SERVICE_COMPENSATION_KINDS = ["monthly", "delivery", "hourly"] as const;
export const SERVICE_FEE_KINDS = [
  "creative",
  "professional",
  "judicial_scrivener",
  "none",
  "unknown",
] as const;
export type ServiceFeeKind = (typeof SERVICE_FEE_KINDS)[number];

function shiftedMonth(on: CalendarDate, months: number) {
  const { year, month } = dateParts(on);
  const next = year * 12 + month - 1 + months;
  const offset = next % 12;
  return { year: (next - offset) / 12, month: offset + 1 };
}

function dayOf(year: number, month: number, day: number) {
  return parseCalendarDate(
    `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  );
}

/** Inclusive last day of the period from the first day, using the last day of the target month when it lacks the corresponding date. */
export function servicePeriodEnd(start: CalendarDate, months: number): CalendarDate {
  const next = shiftedMonth(start, months);
  const last = lastDayOfMonth(next.year, next.month);
  const day = dateParts(start).day;
  return day > dateParts(last).day ? last : addDays(dayOf(next.year, next.month, day), -1);
}

export function continuesServiceContract(
  previousEnd: CalendarDate,
  agreedOn: CalendarDate,
): boolean {
  return agreedOn <= servicePeriodEnd(addDays(previousEnd, 1), 1);
}

export function serviceNoticeDates(start: CalendarDate, endsOn: CalendarDate) {
  if (endsOn < servicePeriodEnd(start, 6)) return null;
  return { decideOn: addDays(endsOn, -45), noticeBy: addDays(endsOn, -30) };
}

export function servicePaymentDates(
  receivedOn: CalendarDate,
  terms: PaymentTerms,
  subject: boolean,
) {
  const dueOn = defaultPayableDueDate(receivedOn, terms);
  const day = daysBetween(receivedOn, dueOn) + 1;
  return { receivedOn, dueOn, day, valid: day >= 1 && (!subject || day <= 60) };
}

export function serviceMonthlySchedule(
  start: CalendarDate,
  end: CalendarDate,
  terms: PaymentTerms,
  subject: boolean,
  receiptDay = 31,
) {
  if (end < start) throw new RangeError("The service term ends before it starts");
  const first = dateParts(start);
  const last = dateParts(end);
  const span = (last.year - first.year) * 12 + last.month - first.month + 1;
  return Array.from({ length: span }, (_, index) => {
    const { year, month } = shiftedMonth(start, index);
    const lastDay = dateParts(lastDayOfMonth(year, month)).day;
    const estimate = dayOf(year, month, Math.min(lastDay, receiptDay));
    const receivedOn = estimate < start ? start : estimate > end ? end : estimate;
    return servicePaymentDates(receivedOn, terms, subject);
  });
}

/** Each new possible due date is established just after a closing day. Check it and the term start. */
export function invalidServicePaymentRule(
  start: CalendarDate,
  end: CalendarDate,
  terms: PaymentTerms,
  subject: boolean,
) {
  if (!subject) return null;
  const dates = [
    start,
    ...serviceMonthlySchedule(start, end, terms, subject, terms.closingDay)
      .map(({ receivedOn }) => addDays(receivedOn, 1))
      .filter((date) => date <= end),
  ];
  return (
    dates.map((date) => servicePaymentDates(date, terms, subject)).find((item) => !item.valid) ??
    null
  );
}

export function serviceWithholdingKind(
  individual: boolean | null,
  kind: ServiceFeeKind,
): FeeWithholdingKind | "none" | "unknown" {
  return individual === true ? kind : "none";
}
