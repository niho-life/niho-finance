import {
  CONTRACT_AMOUNT_UNIT_LABELS,
  type ContractAmountUnit,
} from "@niho-finance/db/contract-rules";
import type { CalendarDate } from "@niho-finance/ledger";
import { formatDate, formatYenDisplay } from "@/lib/format";

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

/** `2026/12/31（木）`: a deadline says its weekday, as it is not moved off a holiday. */
export function dayWithWeekday(date: CalendarDate) {
  return `${formatDate(date)}（${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}）`;
}

export function contractAmount(amount: bigint | null, unit: ContractAmountUnit | null) {
  if (amount === null || unit === null) return "—";
  const yen = `${formatYenDisplay(amount)} 円`;
  return unit === "once" ? yen : `${yen} / ${CONTRACT_AMOUNT_UNIT_LABELS[unit]}`;
}

export function contractsUrl(values: Record<string, string>) {
  const query = new URLSearchParams(Object.entries(values).filter(([, value]) => value));
  return query.size ? `/contracts?${query}` : "/contracts";
}
