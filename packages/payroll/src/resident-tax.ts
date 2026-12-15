import type { Money } from "@niho-finance/ledger";
import { yearMonthParts, type YearMonth } from "./month";

export function residentTaxYearMonth(value: YearMonth) {
  const { year, month } = yearMonthParts(value);
  return { year: month >= 6 ? year : year - 1, index: (month + 6) % 12 };
}

export function residentTaxMonthly(total: Money): Money[] {
  if (total < 0n) throw new RangeError("年税額は 0 円以上で入力してください");
  const usual = (total / 1200n) * 100n;
  return [total - 11n * usual, ...Array<Money>(11).fill(usual)];
}
