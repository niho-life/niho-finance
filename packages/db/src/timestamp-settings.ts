import type { CalendarDate } from "@niho-finance/ledger";

export interface TimestampSettings {
  /** Photos put in on or after this day (JST). */
  from: CalendarDate;
  monthlyLimit: number;
}
