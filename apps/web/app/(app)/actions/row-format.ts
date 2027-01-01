import { dateParts, formatYen, type CalendarDate } from "@niho-finance/ledger";
/** 「12,340」 for money in, 「−12,340」 (U+2212) for money out; never red (05 §3). */
export function signedAmount(value: bigint | string): string {
  const amount = typeof value === "string" ? BigInt(value) : value;
  return amount < 0n ? `−${formatYen(-amount)}` : formatYen(amount);
}

/** `MM/DD`, or `YYYY/MM/DD` when the year is not this year's. */
export function shortDate(date: CalendarDate, thisYear: number): string {
  const { year, monthDay } = shortDateParts(date, thisYear);
  return year ? `${year}/${monthDay}` : monthDay;
}

export function shortDateParts(date: CalendarDate, thisYear: number) {
  const { year, month, day } = dateParts(date);
  const md = `${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}`;
  return { year: year === thisYear ? null : year, monthDay: md };
}
