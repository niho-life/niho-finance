import { isCalendarDate, type CalendarDate } from "@niho-finance/ledger";
import type { AgingSide } from "@niho-finance/reports";

export function agingQuery(raw: { side?: string; asOf?: string }, today: CalendarDate) {
  const side: AgingSide = raw.side === "payable" ? "payable" : "receivable";
  return {
    side,
    asOf: isCalendarDate(raw.asOf) ? raw.asOf : today,
  };
}

export function agingHref(side: AgingSide, asOf: CalendarDate, partner?: string, unknown = false) {
  const query = new URLSearchParams({ side, asOf });
  if (partner !== undefined) query.set("partner", partner);
  if (unknown) query.set("unknown", "1");
  return `/reports/aging?${query}`;
}
